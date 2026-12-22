// Durable Object: SSHSession
// Holds one ssh2.Client + optional shell stream + lazy SFTP channel.
// Tunnels JSON messages between attached WebSockets and the SSH connection.
// The SSH connection outlives its browsers by SESSION_GRACE_MS.

import { DurableObject } from 'cloudflare:workers'
import { Buffer } from 'node:buffer'
// @ts-ignore - ssh2 ships no types; runtime is patched for Workers via patch-package.
import ssh2 from 'ssh2'

import { SESSION_GRACE_MS } from '@tapssh/shared'
import type {
  ClientMessage,
  CreateSessionRequest,
  HostKeyFingerprint,
  ServerMessage,
  SessionState,
  SessionStatus,
  SftpRequest,
} from '@tapssh/shared'

import { CFSockAdapter } from '../lib/cf-sock-adapter.js'
import { OutputLog } from '../lib/output-log.js'
import { answered, RemoteFiles, SftpError, toSftpError } from '../lib/remote-files.js'

interface Env {
  SSH_SESSION: DurableObjectNamespace
}

/** The worker has already checked `host`; `address` is its spelling for `connect()`. */
export type CreateBody = CreateSessionRequest & { address: string }

// Each step of the login has its own limit, so that the time someone takes to
// check a fingerprint doesn't count against the server.
const CONNECT_TIMEOUT_MS = 15_000
const HOST_VERIFY_TIMEOUT_MS = 30_000
const AUTH_TIMEOUT_MS = 30_000

// Cloudflare evicts an object that sees no events for a minute or two, open SSH
// connection or not. An alarm is an event.
const ALARM_INTERVAL_MS = 30_000

// Output a browser may have waiting before the shell is paused for it, and how
// long it may then hold up the shell without catching up at all.
const MAX_UNACKED_BYTES = 1024 * 1024
const STALL_TIMEOUT_MS = 15_000

// How long the SSH connection stays open for a save when the session ends.
const FINISH_SAVE_MS = 10_000

interface Client {
  /** Which page this is. It stays the same when that page connects again. */
  page: string | null
  /** Files tabs only want answers to their own requests. */
  wantsTerminal: boolean
  files: RemoteFiles
  /** Output bytes sent but not drawn yet. null until the browser's first ack. */
  unacked: number | null
}

export class SSHSession extends DurableObject<Env> {
  // Everything lives in memory. After an eviction or a deploy the object starts
  // over from here, and the session it held is gone.
  private status: SessionStatus = 'closed'
  private closedReason: string | null = 'session expired'

  private conn: any | null = null
  private sftp: Promise<any> | null = null
  private readyWaiters: { resolve: () => void; reject: (err: Error) => void }[] = []
  private stepTimer: ReturnType<typeof setTimeout> | undefined

  private clients = new Map<WebSocket, Client>()
  private detachedAt = 0
  /** The terminal that was attached or used last. */
  private frontTerminal: WebSocket | null = null
  /** Saves and clean-ups that go on after their browser left. */
  private unfinished = new Set<Promise<void>>()

  private shell: any | null = null
  private shellState: 'none' | 'wanted' | 'open' = 'none'
  private shellPaused = false
  private stallTimer: ReturnType<typeof setTimeout> | undefined
  private size = { rows: 24, cols: 80 }
  private output = new OutputLog()

  // Host-key trust state.
  private hostFingerprint: HostKeyFingerprint | null = null
  private hostFingerprintExpiresAt = 0
  private hostVerifyCallback: ((trusted: boolean) => void) | null = null
  private trustedKey: string | null = null

  private log(msg: string) {
    console.log(`[do ${this.ctx.id.toString().slice(0, 8)}] ${msg}`)
  }

  private broadcast(payload: ServerMessage) {
    for (const ws of this.clients.keys()) send(ws, payload)
  }

  private broadcastTerminal(payload: ServerMessage) {
    for (const [ws, client] of this.clients) if (client.wantsTerminal) send(ws, payload)
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    switch (url.pathname) {
      case '/create':
        return this.handleCreate(req)
      case '/attach':
        return this.handleAttach(req, url.searchParams)
      case '/state': {
        const state: SessionState = { status: this.status, closedReason: this.closedReason }
        return Response.json(state, { status: this.status === 'closed' ? 410 : 200 })
      }
      case '/disconnect':
        this.teardown('client-disconnect')
        return Response.json({ ok: true })
    }
    return new Response('not found', { status: 404 })
  }

  // ───────── Login ─────────

  private async handleCreate(req: Request): Promise<Response> {
    if (this.conn) {
      return Response.json({ ok: false, error: 'already started' }, { status: 409 })
    }
    const body = await req.json<CreateBody>()

    const conn = new ssh2.Client()
    this.conn = conn
    this.closedReason = null
    this.setStatus('connecting')
    this.limitStep(CONNECT_TIMEOUT_MS, 'The server did not answer in time')

    conn.on('error', (err: any) => this.fail(err?.message || String(err)))
    conn.on('end', () => this.teardown('ssh-end'))
    conn.on('close', () => this.teardown('ssh-close'))
    conn.on('ready', () => {
      clearTimeout(this.stepTimer)
      this.setStatus('ready')
      this.log('ssh ready')
      if (this.shellState === 'wanted') this.openShell()
    })

    // Some servers only take a password as the answer to a question.
    let passwordGiven = false
    conn.on(
      'keyboard-interactive',
      (
        _name: string,
        _instructions: string,
        _lang: string,
        prompts: { prompt: string; echo?: boolean }[],
        answer: (answers: string[]) => void,
      ) => {
        const unexpected =
          prompts.find((p) => !asksForPassword(p)) ?? (passwordGiven ? prompts[0] : null)
        if (unexpected) {
          const question = unexpected.prompt.trim()
          return this.fail(
            /new password/i.test(question)
              ? 'This password has expired. Set a new one with another SSH client first'
              : passwordGiven && asksForPassword(unexpected)
                ? 'The server did not accept this password'
                : `The server asked "${question}", which TapSSH can't answer yet`,
          )
        }
        if (prompts.length > 0) passwordGiven = true
        answer(prompts.map(() => body.password!))
      },
    )

    const cfg: any = {
      host: body.host,
      port: body.port,
      username: body.username,
      // Replaced by limitStep(), which knows about the host key question.
      readyTimeout: 0,
      // Keep the SSH transport alive while the user is idle (mobile screen
      // off, tab backgrounded, etc.). Server replies, client checks, both
      // sides agree the link is healthy. Without this, NAT / Cloudflare /
      // server-side idle reapers can silently drop the connection.
      keepaliveInterval: 20_000,
      keepaliveCountMax: 6,
      hostVerifier: (key: Uint8Array, decide: (trusted: boolean) => void) =>
        this.verifyHost(makeFingerprint(`${body.host}:${body.port}`, key), decide),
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
    if (body.password) {
      cfg.password = body.password
      cfg.tryKeyboard = true
    }
    if (body.privateKey) cfg.privateKey = body.privateKey
    if (body.passphrase) cfg.passphrase = body.passphrase

    try {
      cfg.sock = new CFSockAdapter(body.address, body.port)
      cfg.sock.on('error', (err: any) => this.log('sock error: ' + (err?.message || err)))
      conn.connect(cfg)
    } catch (err: any) {
      cfg.sock?.destroy() // Already open, but ssh2 doesn't know about it yet.
      const error = body.privateKey
        ? describeKeyError(err?.message || String(err), body.privateKey)
        : err?.message || String(err)
      this.teardown('connect-failed: ' + error)
      return Response.json({ ok: false, error }, { status: 400 })
    }
    return Response.json({ ok: true, graceMs: SESSION_GRACE_MS })
  }

  private setStatus(status: SessionStatus) {
    this.status = status
    this.broadcast({ type: 'status', status })
    if (status === 'ready') {
      for (const waiter of this.readyWaiters.splice(0)) waiter.resolve()
    }
  }

  private limitStep(ms: number, message: string) {
    clearTimeout(this.stepTimer)
    this.stepTimer = setTimeout(() => this.fail(message), ms)
  }

  private fail(message: string) {
    if (this.status === 'closed') return
    this.log('ssh error: ' + message)
    this.broadcast({ type: 'error', message })
    this.teardown('ssh-error: ' + message)
  }

  /**
   * Ask the attached browsers whether to trust the host key. The handshake
   * waits until one of them answers.
   */
  private verifyHost(fingerprint: HostKeyFingerprint, decide: (trusted: boolean) => void) {
    // Servers renew their encryption keys during long sessions, and ssh2 asks
    // again every time. The answer for the same host key is known.
    if (this.trustedKey) return decide(fingerprint.sha256 === this.trustedKey)

    this.hostFingerprint = fingerprint
    this.hostFingerprintExpiresAt = Date.now() + HOST_VERIFY_TIMEOUT_MS
    this.hostVerifyCallback = decide
    this.limitStep(HOST_VERIFY_TIMEOUT_MS, 'Host fingerprint not confirmed in time')
    this.setStatus('verifying-host')
    this.broadcast({
      type: 'host.fingerprint',
      fingerprint,
      expiresInMs: HOST_VERIFY_TIMEOUT_MS,
    })
  }

  private answerHostKey(trusted: boolean) {
    const decide = this.hostVerifyCallback
    if (!decide || !this.hostFingerprint) return
    this.hostVerifyCallback = null
    if (!trusted) return this.teardown('host-rejected')
    this.trustedKey = this.hostFingerprint.sha256
    this.limitStep(AUTH_TIMEOUT_MS, 'The server took too long to log in')
    this.setStatus('authenticating')
    decide(true)
  }

  // ───────── Browsers ─────────

  private handleAttach(req: Request, params: URLSearchParams): Response {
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
    const [browser, ws] = Object.values(pair) as [WebSocket, WebSocket]
    ws.accept()
    const page = params.get('page')
    const wantsTerminal = params.get('view') !== 'files'
    this.clients.set(ws, {
      page,
      wantsTerminal,
      files: new RemoteFiles(() => this.getSftp()),
      unacked: null,
    })
    void this.ctx.storage.deleteAlarm()
    ws.addEventListener('message', (ev: MessageEvent) => this.onWsMessage(ws, ev))
    ws.addEventListener('close', () => this.onWsClose(ws))
    ws.addEventListener('error', () => this.onWsClose(ws))
    if (wantsTerminal) this.frontTerminal = ws
    // A phone comes back while its previous connection still looks open. What
    // is stuck in there must not run after all when the network recovers.
    for (const [old, client] of this.clients) {
      if (old === ws || !page || client.page !== page) continue
      if (client.wantsTerminal === wantsTerminal) this.drop(old, 4001, 'replaced')
    }

    send(ws, { type: 'status', status: this.status })
    if (wantsTerminal) {
      if (this.hostFingerprint && this.hostVerifyCallback) {
        // Pending host verification — replay so a fresh tab/refresh sees the
        // dialog. Use a remaining-time hint so the client UI can show countdown.
        send(ws, {
          type: 'host.fingerprint',
          fingerprint: this.hostFingerprint,
          expiresInMs: Math.max(1000, this.hostFingerprintExpiresAt - Date.now()),
        })
      }
      if (this.output.end > 0) this.replay(ws, params.get('since'))
    }
    return new Response(null, { status: 101, webSocket: browser })
  }

  private replay(ws: WebSocket, since: string | null) {
    const { reset, pieces } = this.output.since(since === null ? NaN : Number(since))
    send(ws, { type: 'resumed', reset })
    for (const { data, end } of pieces) send(ws, outputMessage(data, end))
    send(ws, { type: 'terminal.live' })
  }

  private drop(ws: WebSocket, code: number, reason: string) {
    closeSocket(ws, code, reason)
    this.onWsClose(ws)
  }

  private onWsClose(ws: WebSocket) {
    const client = this.clients.get(ws)
    if (!client) return
    this.clients.delete(ws)
    this.finishFiles(client)
    if (this.frontTerminal === ws) {
      const others = [...this.clients].filter(([, other]) => other.wantsTerminal)
      this.frontTerminal = others.at(-1)?.[0] ?? null
    }
    this.throttleShell()
    if (this.clients.size === 0 && this.status !== 'closed') {
      this.log('no browser attached, waiting for one to come back')
      this.detachedAt = Date.now()
      void this.ctx.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS)
    }
  }

  private finishFiles(client: Client) {
    const work = client.files.closeAll()
    this.unfinished.add(work)
    void work.then(() => this.unfinished.delete(work))
  }

  /** Repeats while no browser is attached, to stay in memory and to know when to stop. */
  async alarm() {
    if (this.status === 'closed' || this.clients.size > 0) return
    if (Date.now() - this.detachedAt >= SESSION_GRACE_MS) return this.teardown('grace-expired')
    await this.ctx.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS)
  }

  private onWsMessage(ws: WebSocket, ev: MessageEvent) {
    const client = this.clients.get(ws)
    if (!client) return
    try {
      const text =
        typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)
      this.handleMessage(ws, client, JSON.parse(text) as ClientMessage)
    } catch (err: any) {
      this.log('ignored a message: ' + (err?.message || err))
    }
  }

  private handleMessage(ws: WebSocket, client: Client, msg: ClientMessage) {
    switch (msg.type) {
      case 'shell.start':
        this.resize(msg.rows, msg.cols)
        if (this.shellState !== 'none') return
        this.shellState = 'wanted'
        if (this.status === 'ready') this.openShell()
        return
      case 'terminal.input':
        if (!msg.auto) this.frontTerminal = ws
        else if (this.frontTerminal !== ws) return
        this.shell?.write(Buffer.from(msg.data, 'base64'))
        return
      case 'terminal.resize':
        return this.resize(msg.rows, msg.cols)
      case 'terminal.ack':
        client.unacked = Math.max(0, (client.unacked ?? 0) - msg.bytes)
        return this.throttleShell(true)
      case 'host.trust':
        return this.answerHostKey(true)
      case 'host.reject':
        return this.answerHostKey(false)
      case 'ping':
        return send(ws, { type: 'pong' })
      case 'disconnect':
        return this.teardown('client-disconnect')
      default:
        if (msg.type?.startsWith('sftp.')) void this.answerSftp(ws, client.files, msg)
    }
  }

  // ───────── Shell ─────────

  private openShell() {
    this.shellState = 'open'
    const size = this.size
    this.conn.shell({ ...size, term: 'xterm-256color' }, (err: any, stream: any) => {
      if (err) {
        this.shellState = 'none'
        this.broadcast({ type: 'error', code: 'shell-open', message: err.message })
        return
      }
      this.shell = stream
      if (this.size !== size) stream.setWindow(this.size.rows, this.size.cols, 0, 0)
      const onData = (data: Buffer) => this.onShellOutput(data)
      stream.on('data', onData)
      stream.stderr.on('data', onData)
      stream.on('close', (code: number | null, signal?: string) => {
        this.broadcastTerminal({ type: 'terminal.close', code: code ?? null, signal })
        this.shell = null
        this.teardown('shell-closed')
      })
      this.broadcastTerminal({ type: 'terminal.opened' })
    })
  }

  private resize(rows: number, cols: number) {
    // Remembered as well, for a shell that is still to be opened.
    this.size = { rows, cols }
    this.shell?.setWindow(rows, cols, 0, 0)
  }

  private onShellOutput(data: Buffer) {
    this.output.push(data)
    const message = JSON.stringify(outputMessage(data, this.output.end))
    for (const [ws, client] of this.clients) {
      if (!client.wantsTerminal) continue
      send(ws, message)
      if (client.unacked !== null) client.unacked += data.length
    }
    this.throttleShell()
  }

  /**
   * Stop reading from the shell while a browser is too far behind. The SSH
   * window then fills up and the program itself waits, instead of its output
   * piling up here. Without a browser the shell runs freely.
   */
  private throttleShell(progress = false) {
    const limit = this.shellPaused ? MAX_UNACKED_BYTES / 2 : MAX_UNACKED_BYTES
    const behind = [...this.clients].filter(([, client]) => (client.unacked ?? 0) > limit)
    if (behind.length === 0) {
      clearTimeout(this.stallTimer)
      if (this.shellPaused) this.shell?.resume()
      this.shellPaused = false
      return
    }
    if (this.shellPaused && !progress) return
    this.shellPaused = true
    this.shell?.pause()
    // A phone that went to sleep must not hold up the program forever. It can
    // reattach and catch up from the log.
    clearTimeout(this.stallTimer)
    this.stallTimer = setTimeout(() => {
      for (const [ws] of behind) this.drop(ws, 4000, 'too far behind')
    }, STALL_TIMEOUT_MS)
  }

  // ───────── SFTP ─────────

  private async answerSftp(ws: WebSocket, files: RemoteFiles, request: SftpRequest) {
    const { requestId } = request
    try {
      send(ws, { type: 'sftp.result', requestId, ok: true, ...(await files.handle(request)) })
    } catch (err) {
      const { message, code } = toSftpError(err)
      send(ws, { type: 'sftp.result', requestId, ok: false, error: message, code })
    }
  }

  /** One channel for everyone, replaced when the server's SFTP process ends. */
  private getSftp(): Promise<any> {
    if (this.sftp) return this.sftp
    const opening = this.openSftp()
    const forget = () => {
      if (this.sftp === opening) this.sftp = null
    }
    opening.then((sftp) => sftp.on('end', forget), forget)
    return (this.sftp = opening)
  }

  private async openSftp(): Promise<any> {
    // Asking for a channel before the login is done makes the server hang up.
    await this.whenReady()
    const sftp = await answered<any>((done) => this.conn.sftp(done)).catch((err) => {
      // Not as it is: `code` can be an exit code here instead of an SFTP status.
      throw new SftpError('failed', `This server gives no access to files: ${err?.message || err}`)
    })
    sftp.on('error', (err: any) => this.log('sftp error: ' + (err?.message || err)))
    return sftp
  }

  private whenReady(): Promise<void> {
    if (this.status === 'ready') return Promise.resolve()
    return new Promise((resolve, reject) => this.readyWaiters.push({ resolve, reject }))
  }

  private teardown(reason: string) {
    if (this.status === 'closed') return
    this.status = 'closed'
    this.closedReason = reason
    clearTimeout(this.stepTimer)
    clearTimeout(this.stallTimer)
    void this.ctx.storage.deleteAlarm()
    for (const waiter of this.readyWaiters.splice(0)) {
      waiter.reject(new SftpError('failed', 'The session has ended'))
    }
    this.broadcast({ type: 'status', status: 'closed', reason })
    for (const [ws, client] of this.clients) {
      closeSocket(ws, 1000, reason)
      this.finishFiles(client)
    }
    this.clients.clear()
    if (this.shell) {
      try {
        this.shell.end()
      } catch {}
      this.shell = null
    }
    this.sftp = null
    void this.hangUp(this.conn)
    this.conn = null
    this.log(`teardown: ${reason}`)
  }

  private async hangUp(conn: any) {
    // A save that is cut off can leave half a file behind.
    if (this.unfinished.size > 0) {
      const limit = new Promise((resolve) => setTimeout(resolve, FINISH_SAVE_MS))
      await Promise.race([Promise.all(this.unfinished), limit])
    }
    try {
      conn?.end()
    } catch {}
  }
}

// ───────── Helpers ─────────

function send(ws: WebSocket, payload: ServerMessage | string) {
  try {
    ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload))
  } catch {}
}

/** A reason longer than 123 bytes makes `close()` throw, and the socket stays open. */
function closeSocket(ws: WebSocket, code: number, reason: string) {
  let end = reason.length
  while (Buffer.byteLength(reason.slice(0, end)) > 123) end--
  try {
    ws.close(code, reason.slice(0, end))
  } catch {}
}

function outputMessage(data: Uint8Array, end: number): ServerMessage {
  const base64 = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')
  return { type: 'terminal.output', data: base64, end }
}

/** Whether a login question can be answered with the password from the form. */
function asksForPassword({ prompt, echo }: { prompt: string; echo?: boolean }): boolean {
  if (echo) return false
  // Leave out names, as in "Password for me@vscode-box:".
  const words = prompt.replace(/\S+@\S+/g, '')
  if (/one.?time/i.test(words)) return false
  return /password/i.test(words) || !/\b((pass)?code|token|otp|factor)\b/i.test(words)
}

function describeKeyError(message: string, key: string): string {
  if (/no passphrase given/i.test(message)) return 'This key needs its passphrase.'
  if (/integrity check failed|bad (decrypt|passphrase)|authenticat/i.test(message)) {
    return 'Wrong passphrase for this key.'
  }
  if (/BEGIN (ENCRYPTED )?PRIVATE KEY/.test(key)) {
    return (
      'This key is in PKCS#8 format, which TapSSH cannot read. ' +
      'Convert it with "ssh-keygen -p -f <key file>", then paste it again.'
    )
  }
  return message
}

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
