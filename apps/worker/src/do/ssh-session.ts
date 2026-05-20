// Durable Object: SSHSession
// Holds one ssh2.Client + optional shell stream + lazy SFTP handle.
// Tunnels JSON messages between attached WebSockets and the SSH connection.
// Reconnect grace window: SSH stays alive briefly after the last WS detaches.

import { DurableObject } from 'cloudflare:workers'
import { Buffer } from 'node:buffer'
// @ts-ignore - ssh2 ships no types; runtime is patched for Workers via patch-package.
import ssh2 from 'ssh2'

import type {
  ClientMessage,
  HostKeyFingerprint,
  ServerMessage,
  SessionStatus,
  SftpEntry,
  SftpStat,
} from '@tapssh/shared'

import { CFSockAdapter } from '../lib/cf-sock-adapter.js'

interface Env {
  SSH_SESSION: DurableObjectNamespace
}

interface CreateBody {
  host: string
  port: number
  username: string
  password?: string
  privateKey?: string
  passphrase?: string
  graceMs?: number
}

// Keep detached mobile sessions alive for a long window. Mobile browsers often
// suspend/kill WebSockets while the SSH transport is still fine. We only tear
// down immediately when the SSH shell exits, SSH transport errors/closes, host
// is rejected, or the user explicitly disconnects. If the browser detaches,
// keep the SSH session available for manual reattach instead of killing it
// after a short grace window.
const DEFAULT_GRACE_MS = 24 * 60 * 60_000 // 24 hours detached grace
const OUTPUT_LOG_MAX = 200

export class SSHSession extends DurableObject<Env> {
  conn: any | null = null
  shellStream: any | null = null
  sftpHandle: any | null = null
  status: SessionStatus = 'connecting'
  closedReason: string | null = null

  sockets: Set<WebSocket> = new Set()
  graceTimer: ReturnType<typeof setTimeout> | null = null
  graceMs: number = DEFAULT_GRACE_MS

  outputLog: string[] = []
  pendingShellStart: { rows: number; cols: number } | null = null

  // Host-key trust state.
  hostFingerprint: HostKeyFingerprint | null = null
  hostFingerprintExpiresAt: number | null = null
  hostVerifyCallback: ((trusted: boolean) => void) | null = null
  hostVerifyTimer: ReturnType<typeof setTimeout> | null = null
  hostTrusted = false

  log(msg: string) {
    console.log(`[do ${this.ctx.id.toString().slice(0, 8)}] ${msg}`)
  }

  broadcast(payload: ServerMessage) {
    const msg = JSON.stringify(payload)
    for (const ws of this.sockets) {
      try {
        ws.send(msg)
      } catch {}
    }
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname === '/create') return this.handleCreate(req)
    if (url.pathname === '/attach') return this.handleAttach(req)
    if (url.pathname === '/state') {
      return Response.json({
        status: this.status,
        sockets: this.sockets.size,
        closedReason: this.closedReason,
        outputLogFrames: this.outputLog.length,
        graceMs: this.graceMs,
      })
    }
    return new Response('not found', { status: 404 })
  }

  async handleCreate(req: Request): Promise<Response> {
    if (this.conn) {
      return Response.json({ ok: false, error: 'already started' }, { status: 409 })
    }
    const body = await req.json<CreateBody>()
    if (typeof body?.graceMs === 'number' && body.graceMs > 0) {
      this.graceMs = body.graceMs
    }

    const conn = new ssh2.Client()
    this.conn = conn
    this.status = 'connecting'

    conn.on('error', (err: any) => {
      this.log('ssh error: ' + (err?.message || err))
      this.broadcast({
        type: 'error',
        code: err?.code,
        message: err?.message || String(err),
        level: err?.level,
      })
      this.teardown('ssh-error: ' + (err?.message || err))
    })
    conn.on('end', () => this.teardown('ssh-end'))
    conn.on('close', () => this.teardown('ssh-close'))
    conn.on('ready', () => {
      this.status = 'ready'
      this.broadcast({ type: 'status', status: 'ready' })
      this.log('ssh ready')
      if (this.pendingShellStart) {
        const { rows, cols } = this.pendingShellStart
        this.pendingShellStart = null
        this.log(`flush pending shell.start ${rows}x${cols}`)
        this.startShell(rows, cols)
      }
    })

    let sock: CFSockAdapter
    try {
      sock = new CFSockAdapter(body.host, body.port)
    } catch (err: any) {
      this.teardown('connect-failed: ' + (err?.message || err))
      return Response.json(
        { ok: false, error: 'connect failed: ' + (err?.message || err) },
        { status: 502 },
      )
    }
    sock.on('error', (err: any) => this.log('sock error: ' + (err?.message || err)))

    const hostId = `${body.host}:${body.port}`
    const HOST_VERIFY_TIMEOUT_MS = 30_000

    const cfg: any = {
      host: body.host,
      port: body.port,
      username: body.username,
      sock,
      readyTimeout: 15_000,
      // Keep the SSH transport alive while the user is idle (mobile screen
      // off, tab backgrounded, etc.). Server replies, client checks, both
      // sides agree the link is healthy. Without this, NAT / Cloudflare /
      // server-side idle reapers can silently drop the connection.
      keepaliveInterval: 20_000,
      keepaliveCountMax: 6,
      hostVerifier: (key: any, callback: (trusted: boolean) => void) => {
        // ssh2 calls this synchronously during the handshake. We hash the
        // host public key, broadcast the fingerprint to all attached sockets,
        // and stash the callback so client trust/reject responses can resume
        // or abort the handshake. If no client responds within the timeout,
        // the connection is rejected and the DO tears down.
        try {
          const buf: Buffer = Buffer.isBuffer(key) ? key : Buffer.from(key)
          const fingerprint = makeFingerprint(hostId, buf)
          this.hostFingerprint = fingerprint
          this.hostFingerprintExpiresAt = Date.now() + HOST_VERIFY_TIMEOUT_MS
          this.hostVerifyCallback = callback
          this.status = 'verifying-host'
          this.broadcast({ type: 'status', status: 'verifying-host' })
          this.broadcast({
            type: 'host.fingerprint',
            fingerprint,
            expiresInMs: HOST_VERIFY_TIMEOUT_MS,
          })
          this.log(`host fingerprint ${fingerprint.openssh}`)
          this.hostVerifyTimer = setTimeout(() => {
            if (!this.hostVerifyCallback) return
            this.log('host verification timed out')
            this.broadcast({
              type: 'error',
              code: 'HOST_VERIFY_TIMEOUT',
              message: 'Host fingerprint not confirmed in time',
            })
            try { this.hostVerifyCallback(false) } catch {}
            this.hostVerifyCallback = null
            this.hostVerifyTimer = null
          }, HOST_VERIFY_TIMEOUT_MS)
        } catch (err: any) {
          this.log('hostVerifier error: ' + (err?.message || err))
          callback(false)
        }
      },
      algorithms: {
        cipher: ['aes128-ctr', 'aes192-ctr', 'aes256-ctr'],
        hmac: [
          'hmac-sha2-256-etm@openssh.com',
          'hmac-sha2-512-etm@openssh.com',
          'hmac-sha2-256',
          'hmac-sha2-512',
        ],
      },
    }
    if (body.password) cfg.password = body.password
    if (body.privateKey) cfg.privateKey = body.privateKey
    if (body.passphrase) cfg.passphrase = body.passphrase

    try {
      conn.connect(cfg)
    } catch (err: any) {
      this.teardown('connect-throw: ' + (err?.message || err))
      return Response.json(
        { ok: false, error: 'connect throw: ' + (err?.message || err) },
        { status: 502 },
      )
    }
    return Response.json({
      ok: true,
      sessionId: this.ctx.id.toString(),
      graceMs: this.graceMs,
    })
  }

  handleAttach(req: Request): Response {
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('expected upgrade', { status: 426 })
    }
    if (this.status === 'closed') {
      return Response.json(
        { ok: false, error: 'session closed', reason: this.closedReason },
        { status: 410 },
      )
    }
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket]
    server.accept()
    this.sockets.add(server)
    if (this.graceTimer) {
      clearTimeout(this.graceTimer)
      this.graceTimer = null
      this.log('grace cancelled — reattach')
    }
    server.addEventListener('message', (ev: MessageEvent) => this.onWsMessage(server, ev))
    server.addEventListener('close', () => this.onWsClose(server))
    server.addEventListener('error', () => this.onWsClose(server))

    server.send(JSON.stringify({ type: 'status', status: this.status }))
    if (this.hostFingerprint && this.hostVerifyCallback) {
      // Pending host verification — replay so a fresh tab/refresh sees the
      // dialog. Use a remaining-time hint so the client UI can show countdown.
      const remaining = Math.max(
        1000,
        (this.hostFingerprintExpiresAt ?? Date.now()) - Date.now(),
      )
      server.send(
        JSON.stringify({
          type: 'host.fingerprint',
          fingerprint: this.hostFingerprint,
          expiresInMs: remaining,
        }),
      )
    }
    if (this.outputLog.length) {
      server.send(JSON.stringify({ type: 'resumed', frames: this.outputLog.length }))
      for (const frame of this.outputLog) server.send(frame)
    }
    return new Response(null, { status: 101, webSocket: client })
  }

  onWsClose(ws: WebSocket) {
    this.sockets.delete(ws)
    if (this.sockets.size === 0 && this.status !== 'closed') {
      this.log(`no listeners — start grace ${this.graceMs}ms`)
      this.graceTimer = setTimeout(() => {
        this.log('grace expired — tearing down ssh')
        this.teardown('grace-expired')
      }, this.graceMs)
    }
  }

  onWsMessage(_ws: WebSocket, ev: MessageEvent) {
    let msg: ClientMessage
    try {
      const text =
        typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)
      msg = JSON.parse(text) as ClientMessage
    } catch {
      return
    }
    switch (msg.type) {
      case 'shell.start':
        return this.startShell(msg.rows, msg.cols)
      case 'host.trust': {
        if (this.hostVerifyCallback) {
          this.log('host trusted by client')
          this.hostTrusted = true
          if (this.hostVerifyTimer) {
            clearTimeout(this.hostVerifyTimer)
            this.hostVerifyTimer = null
          }
          const cb = this.hostVerifyCallback
          this.hostVerifyCallback = null
          this.status = 'authenticating'
          this.broadcast({ type: 'status', status: 'authenticating' })
          try { cb(true) } catch {}
        }
        return
      }
      case 'host.reject': {
        if (this.hostVerifyCallback) {
          this.log('host rejected by client')
          if (this.hostVerifyTimer) {
            clearTimeout(this.hostVerifyTimer)
            this.hostVerifyTimer = null
          }
          const cb = this.hostVerifyCallback
          this.hostVerifyCallback = null
          try { cb(false) } catch {}
          this.teardown('host-rejected')
        }
        return
      }
      case 'terminal.input':
        if (this.shellStream) this.shellStream.write(Buffer.from(msg.data, 'base64'))
        return
      case 'terminal.resize':
        if (this.shellStream) this.shellStream.setWindow(msg.rows, msg.cols, 0, 0)
        return
      case 'sftp.list':
        return this.sftpOp(msg.requestId, async (sftp) => {
          const entries: SftpEntry[] = await new Promise((res, rej) =>
            sftp.readdir(msg.path, (e: any, r: any[]) =>
              e
                ? rej(e)
                : res(
                    r.map((x: any) => ({
                      name: x.filename,
                      longname: x.longname,
                      size: x.attrs?.size,
                      mode: x.attrs?.mode,
                      mtime: x.attrs?.mtime,
                    })),
                  ),
            ),
          )
          return { op: 'list' as const, path: msg.path, entries }
        })
      case 'sftp.read':
        return this.sftpOp(msg.requestId, async (sftp) => {
          const buf: Buffer = await new Promise((res, rej) =>
            sftp.readFile(msg.path, (e: any, d: Buffer) => (e ? rej(e) : res(d))),
          )
          const enc = msg.encoding || 'utf8'
          return {
            op: 'read' as const,
            path: msg.path,
            bytes: buf.length,
            content: enc === 'base64' ? buf.toString('base64') : buf.toString('utf8'),
            encoding: enc,
          }
        })
      case 'sftp.write':
        return this.sftpOp(msg.requestId, async (sftp) => {
          const enc = msg.encoding || 'utf8'
          const buf =
            enc === 'base64'
              ? Buffer.from(msg.content, 'base64')
              : Buffer.from(msg.content, 'utf8')
          await new Promise<void>((res, rej) =>
            sftp.writeFile(msg.path, buf, (e: any) => (e ? rej(e) : res())),
          )
          return { op: 'write' as const, path: msg.path, bytes: buf.length }
        })
      case 'sftp.rename':
        return this.sftpOp(msg.requestId, async (sftp) => {
          await new Promise<void>((res, rej) =>
            sftp.rename(msg.from, msg.to, (e: any) => (e ? rej(e) : res())),
          )
          return { op: 'rename' as const, from: msg.from, to: msg.to }
        })
      case 'sftp.posixRename':
        return this.sftpOp(msg.requestId, async (sftp) => {
          // OpenSSH `posix-rename@openssh.com` extension — atomic rename that
          // overwrites the target if it exists. Standard SFTP v3 rename is
          // forbidden from overwriting, which is why we need this for atomic
          // saves. ssh2 exposes it as ext_openssh_rename.
          if (typeof sftp.ext_openssh_rename !== 'function') {
            const err: any = new Error(
              'posix-rename extension not supported by remote sftp server',
            )
            err.code = 'NO_EXT'
            throw err
          }
          await new Promise<void>((res, rej) =>
            sftp.ext_openssh_rename(msg.from, msg.to, (e: any) =>
              e ? rej(e) : res(),
            ),
          )
          return { op: 'posixRename' as const, from: msg.from, to: msg.to }
        })
      case 'sftp.unlink':
        return this.sftpOp(msg.requestId, async (sftp) => {
          await new Promise<void>((res, rej) =>
            sftp.unlink(msg.path, (e: any) => (e ? rej(e) : res())),
          )
          return { op: 'unlink' as const, path: msg.path }
        })
      case 'sftp.mkdir':
        return this.sftpOp(msg.requestId, async (sftp) => {
          await new Promise<void>((res, rej) =>
            sftp.mkdir(msg.path, (e: any) => (e ? rej(e) : res())),
          )
          return { op: 'mkdir' as const, path: msg.path }
        })
      case 'sftp.rmdir':
        return this.sftpOp(msg.requestId, async (sftp) => {
          await new Promise<void>((res, rej) =>
            sftp.rmdir(msg.path, (e: any) => (e ? rej(e) : res())),
          )
          return { op: 'rmdir' as const, path: msg.path }
        })
      case 'sftp.stat':
        return this.sftpOp(msg.requestId, async (sftp) => {
          const stat: any = await new Promise((res, rej) =>
            sftp.stat(msg.path, (e: any, s: any) => (e ? rej(e) : res(s))),
          )
          const out: SftpStat = {
            size: stat?.size,
            mode: stat?.mode,
            mtime: stat?.mtime,
            atime: stat?.atime,
            isDirectory: typeof stat?.isDirectory === 'function' ? stat.isDirectory() : null,
          }
          return { op: 'stat' as const, path: msg.path, stat: out }
        })
      case 'ping':
        return this.broadcast({ type: 'pong' })
      case 'disconnect':
        return this.teardown('client-disconnect')
    }
  }

  startShell(rows: number, cols: number) {
    if (!this.conn || this.shellStream) return
    if (this.status !== 'ready') {
      this.pendingShellStart = { rows, cols }
      this.log(`shell.start queued — status=${this.status}`)
      return
    }
    this.conn.shell(
      { rows, cols, term: 'xterm-256color' } as any,
      (err: any, stream: any) => {
        if (err) {
          this.broadcast({
            type: 'error',
            code: 'shell-open',
            message: err.message,
          })
          return
        }
        this.shellStream = stream
        const onData = (d: Buffer) => {
          const frame = JSON.stringify({
            type: 'terminal.output',
            data: d.toString('base64'),
          })
          this.outputLog.push(frame)
          if (this.outputLog.length > OUTPUT_LOG_MAX) this.outputLog.shift()
          for (const ws of this.sockets) {
            try {
              ws.send(frame)
            } catch {}
          }
        }
        stream.on('data', onData)
        stream.stderr.on('data', onData)
        stream.on('close', (code: number, signal: string) => {
          this.broadcast({ type: 'terminal.close', code, signal })
          this.shellStream = null
          this.teardown('shell-closed')
        })
        this.broadcast({ type: 'terminal.opened', rows, cols })
      },
    )
  }

  async sftpOp(
    requestId: string,
    fn: (sftp: any) => Promise<Omit<Extract<ServerMessage, { type: 'sftp.result'; ok: true }>, 'type' | 'requestId' | 'ok'>>,
  ) {
    try {
      const sftp = await this.getSftp()
      const result = await fn(sftp)
      this.broadcast({
        type: 'sftp.result',
        requestId,
        ok: true,
        ...result,
      } as ServerMessage)
    } catch (e: any) {
      this.broadcast({
        type: 'sftp.result',
        requestId,
        ok: false,
        error: e?.message || String(e),
        code: e?.code,
      })
    }
  }

  getSftp(): Promise<any> {
    if (this.sftpHandle) return Promise.resolve(this.sftpHandle)
    return new Promise((res, rej) =>
      this.conn.sftp((e: any, sftp: any) => {
        if (e) return rej(e)
        this.sftpHandle = sftp
        res(sftp)
      }),
    )
  }

  teardown(reason: string) {
    if (this.status === 'closed') return
    this.status = 'closed'
    this.closedReason = reason
    if (this.graceTimer) {
      clearTimeout(this.graceTimer)
      this.graceTimer = null
    }
    this.broadcast({ type: 'status', status: 'closed', reason })
    for (const ws of this.sockets) {
      try {
        ws.close(1000, reason)
      } catch {}
    }
    this.sockets.clear()
    if (this.shellStream) {
      try {
        this.shellStream.end()
      } catch {}
      this.shellStream = null
    }
    this.sftpHandle = null
    if (this.conn) {
      try {
        this.conn.end()
      } catch {}
      this.conn = null
    }
    this.log(`teardown: ${reason}`)
  }
}

// ───────── Helpers ─────────

/**
 * Hash an SSH host public key blob into the fingerprint payload we send to
 * the client. We use Web Crypto's SHA-256 (synchronously buffered) and
 * derive an OpenSSH-style label.
 *
 * Note: ssh2's hostVerifier callback expects a synchronous response. Web
 * Crypto's digest is async, so we do the hashing during a *synchronous*
 * setup window: ssh2 calls the verifier mid-handshake but our verifier
 * is allowed to defer the callback — we kick off the hash asynchronously
 * and broadcast the fingerprint when it's ready. The handshake stays paused
 * until the user (or an auto-trust message from the client) responds.
 *
 * Implementation here is sync because we hash via a tiny SubtleCrypto
 * compatibility shim using the buffer's `Uint8Array` view; the resulting
 * `digest` Promise must be awaited by callers. We expose this as async by
 * wrapping in a wait-and-set pattern in the verifier.
 */
function makeFingerprint(hostId: string, key: Uint8Array): HostKeyFingerprint {
  const sha = sha256Hex(key)
  const colons = sha.match(/.{1,2}/g)!.join(':')
  const openssh = `SHA256:${base64NoPad(sha256Bytes(key))}`
  return {
    hostId,
    algorithm: detectAlgorithm(key),
    sha256: sha,
    sha256Colons: colons,
    openssh,
  }
}

function detectAlgorithm(key: Uint8Array): string {
  // OpenSSH wire-format key: 4-byte big-endian length + algo string.
  if (key.length < 4) return 'unknown'
  const len =
    (key[0]! << 24) | (key[1]! << 16) | (key[2]! << 8) | key[3]!
  if (len <= 0 || len > 64 || key.length < 4 + len) return 'unknown'
  let s = ''
  for (let i = 0; i < len; i++) s += String.fromCharCode(key[4 + i]!)
  return s
}

/**
 * Tiny synchronous SHA-256 (FIPS 180-4) so the verifier callback path stays
 * sync. ssh2's hostVerifier signature is callback-based — we're allowed to
 * defer the callback, but we want the fingerprint payload available before
 * the first broadcast frame.
 */
function sha256Bytes(bytes: Uint8Array): Uint8Array {
  // Allocate working buffers.
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ])
  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  // Pad: append 0x80, then zeros, last 8 bytes are big-endian bit length.
  const bitLen = bytes.length * 8
  const padLen = (bytes.length + 9 + 63) & ~63
  const padded = new Uint8Array(padLen)
  padded.set(bytes, 0)
  padded[bytes.length] = 0x80
  // 64-bit big-endian length: high 32 = 0 (we cap < 2^32 byte input).
  const off = padLen - 4
  padded[off] = (bitLen >>> 24) & 0xff
  padded[off + 1] = (bitLen >>> 16) & 0xff
  padded[off + 2] = (bitLen >>> 8) & 0xff
  padded[off + 3] = bitLen & 0xff

  const w = new Uint32Array(64)
  for (let chunk = 0; chunk < padLen; chunk += 64) {
    for (let i = 0; i < 16; i++) {
      const j = chunk + i * 4
      w[i] = (padded[j]! << 24) | (padded[j + 1]! << 16) | (padded[j + 2]! << 8) | padded[j + 3]!
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, hh = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + K[i]! + w[i]!) | 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const mj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + mj) | 0
      hh = g; g = f; f = e
      e = (d + t1) | 0
      d = c; c = b; b = a
      a = (t1 + t2) | 0
    }
    h0 = (h0 + a) | 0
    h1 = (h1 + b) | 0
    h2 = (h2 + c) | 0
    h3 = (h3 + d) | 0
    h4 = (h4 + e) | 0
    h5 = (h5 + f) | 0
    h6 = (h6 + g) | 0
    h7 = (h7 + hh) | 0
  }
  const out = new Uint8Array(32)
  const writeWord = (offset: number, val: number) => {
    out[offset] = (val >>> 24) & 0xff
    out[offset + 1] = (val >>> 16) & 0xff
    out[offset + 2] = (val >>> 8) & 0xff
    out[offset + 3] = val & 0xff
  }
  writeWord(0, h0)
  writeWord(4, h1)
  writeWord(8, h2)
  writeWord(12, h3)
  writeWord(16, h4)
  writeWord(20, h5)
  writeWord(24, h6)
  writeWord(28, h7)
  return out
}

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

function sha256Hex(bytes: Uint8Array): string {
  const out = sha256Bytes(bytes)
  let s = ''
  for (let i = 0; i < out.length; i++) {
    s += out[i]!.toString(16).padStart(2, '0')
  }
  return s
}

function base64NoPad(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!)
  return btoa(s).replace(/=+$/, '')
}
