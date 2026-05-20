import { Hono } from 'hono'
import { connect } from 'cloudflare:sockets'
import { EventEmitter } from 'node:events'
import { Buffer } from 'node:buffer'
import { DurableObject } from 'cloudflare:workers'
// @ts-ignore - ssh2 has no types in spike
import ssh2 from 'ssh2'

interface Env {
  SSH_SESSION: DurableObjectNamespace
}

// ---------------------------------------------------------------------------
// CFSockAdapter — Node-net.Socket-like duplex over Cloudflare TCP socket.
// Identical to spike 001-007 implementation, kept inline so the DO entry
// is self-contained.

class CFSockAdapter extends EventEmitter {
  socket: any
  writer: WritableStreamDefaultWriter<Uint8Array>
  reader: ReadableStreamDefaultReader<Uint8Array>
  writable = true
  readable = true
  destroyed = false
  pumpStarted = false
  buffered: Buffer[] = []
  _readableState = { ended: false }
  _writableState = { ended: false, finished: false }

  constructor(host: string, port: number) {
    super()
    this.socket = connect({ hostname: host, port })
    this.writer = this.socket.writable.getWriter()
    this.reader = this.socket.readable.getReader()
    queueMicrotask(() => this.emit('connect'))
    this.socket.closed
      .then(() => this._closed(undefined))
      .catch((err: any) => this._closed(err))
  }
  on(event: string | symbol, listener: (...args: any[]) => void) {
    super.on(event, listener)
    if (event === 'data' && !this.pumpStarted) {
      this.pumpStarted = true
      const pending = this.buffered
      this.buffered = []
      for (const chunk of pending) this.emit('data', chunk)
      this._startReadPump()
    }
    return this
  }
  setNoDelay() { return this }
  setKeepAlive() { return this }
  setTimeout() { return this }
  unref() { return this }
  ref() { return this }
  connect(_opts: any, cb?: () => void) {
    if (typeof cb === 'function') queueMicrotask(cb)
    return this
  }
  pause() { return this }
  resume() { return this }
  pipe(_dest: any) { return _dest }
  removeAllListeners(ev?: string) { super.removeAllListeners(ev); return this }
  async _startReadPump() {
    try {
      while (!this.destroyed) {
        const { value, done } = await this.reader.read()
        if (done) break
        if (value && value.byteLength) this.emit('data', Buffer.from(value))
      }
      this._closed(undefined)
    } catch (err) {
      this._closed(err as Error)
    }
  }
  _closed(err: any) {
    if (this.destroyed) return
    this.destroyed = true
    this.readable = false
    this.writable = false
    this._readableState.ended = true
    this._writableState.ended = true
    this._writableState.finished = true
    if (err) this.emit('error', err)
    this.emit('end')
    this.emit('close', !!err)
  }
  write(data: any, _enc?: any, cb?: (err?: Error | null) => void) {
    const u8 =
      data instanceof Uint8Array ? data
      : typeof data === 'string' ? new TextEncoder().encode(data)
      : new Uint8Array(data)
    this.writer.write(u8).then(
      () => cb && cb(null),
      (err) => cb && cb(err),
    )
    return true
  }
  end(data?: any, _enc?: any, cb?: () => void) {
    const finish = () => this.writer.close().then(() => cb && cb(), () => cb && cb())
    if (data) this.write(data, _enc, finish)
    else finish()
    return this
  }
  destroy(err?: any) {
    try { this.socket.close() } catch {}
    this._closed(err)
    return this
  }
}

// ---------------------------------------------------------------------------
// Durable Object: SSHSession

export class SSHSession extends DurableObject {
  // SSH state
  conn: any | null = null
  shellStream: any | null = null
  sftpHandle: any | null = null
  status: 'connecting' | 'authenticating' | 'ready' | 'closed' = 'connecting'
  closedReason: string | null = null

  // WebSocket state
  sockets: Set<WebSocket> = new Set()
  graceTimer: any = null
  graceMs: number = 5000

  // Replay ring buffer of recent terminal output (base64 frames).
  outputLog: string[] = []
  outputLogMax = 200

  log(msg: string) {
    // Visible in `wrangler dev` console.
    console.log(`[do ${this.ctx.id.toString().slice(0, 8)}] ${msg}`)
  }

  broadcast(payload: Record<string, any>) {
    const msg = JSON.stringify(payload)
    for (const ws of this.sockets) {
      try { ws.send(msg) } catch {}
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
      })
    }
    return new Response('not found', { status: 404 })
  }

  async handleCreate(req: Request): Promise<Response> {
    if (this.conn) {
      return Response.json({ ok: false, error: 'already started' }, { status: 409 })
    }
    const body = await req.json<{
      host: string
      port: number
      username: string
      password?: string
      privateKey?: string
      graceMs?: number
    }>()
    if (typeof body.graceMs === 'number') this.graceMs = body.graceMs

    const conn = new ssh2.Client()
    this.conn = conn
    this.status = 'connecting'

    conn.on('error', (err: any) => {
      this.log('ssh error: ' + (err?.message || err))
      this.broadcast({ type: 'error', code: err?.code, message: err?.message || String(err), level: err?.level })
      this.teardown('ssh-error: ' + (err?.message || err))
    })
    conn.on('end', () => this.teardown('ssh-end'))
    conn.on('close', () => this.teardown('ssh-close'))
    conn.on('ready', () => {
      this.status = 'ready'
      this.broadcast({ type: 'status', status: 'ready' })
      this.log('ssh ready')
    })

    let sock: CFSockAdapter
    try {
      sock = new CFSockAdapter(body.host, body.port)
    } catch (err: any) {
      this.teardown('connect-failed: ' + (err?.message || err))
      return Response.json({ ok: false, error: 'connect failed: ' + (err?.message || err) }, { status: 502 })
    }
    sock.on('error', (err: any) => this.log('sock error: ' + (err?.message || err)))

    const cfg: any = {
      host: body.host,
      port: body.port,
      username: body.username,
      sock,
      readyTimeout: 15000,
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
    try {
      conn.connect(cfg)
    } catch (err: any) {
      this.teardown('connect-throw: ' + (err?.message || err))
      return Response.json({ ok: false, error: 'connect throw: ' + (err?.message || err) }, { status: 502 })
    }

    return Response.json({ ok: true, sessionId: this.ctx.id.toString(), graceMs: this.graceMs })
  }

  handleAttach(req: Request): Response {
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('expected upgrade', { status: 426 })
    }
    if (this.status === 'closed') {
      return Response.json({ ok: false, error: 'session closed', reason: this.closedReason }, { status: 410 })
    }
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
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
    // Initial sync
    server.send(JSON.stringify({ type: 'status', status: this.status }))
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
    let msg: any
    try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)) }
    catch { return }
    switch (msg.type) {
      case 'shell.start': return this.startShell(msg.rows ?? 24, msg.cols ?? 80)
      case 'terminal.input': return this.shellStream && this.shellStream.write(Buffer.from(msg.data, 'base64'))
      case 'terminal.resize': return this.shellStream && this.shellStream.setWindow(msg.rows, msg.cols, 0, 0)
      case 'sftp.list': return this.sftpOp(msg, async (sftp) => new Promise((res, rej) => sftp.readdir(msg.path, (e: any, r: any[]) => e ? rej(e) : res(
        r.map((x) => ({ name: x.filename, longname: x.longname, size: x.attrs?.size, mode: x.attrs?.mode, mtime: x.attrs?.mtime })),
      ))))
      case 'sftp.read': return this.sftpOp(msg, (sftp) => new Promise((res, rej) => sftp.readFile(msg.path, (e: any, d: Buffer) => e ? rej(e) : res({
        bytes: d.length,
        encoding: msg.encoding || 'utf8',
        content: msg.encoding === 'base64' ? d.toString('base64') : d.toString('utf8'),
      }))))
      case 'sftp.write': {
        const enc = msg.encoding || 'utf8'
        const buf = enc === 'base64' ? Buffer.from(msg.content, 'base64') : Buffer.from(msg.content, 'utf8')
        return this.sftpOp(msg, (sftp) => new Promise((res, rej) => sftp.writeFile(msg.path, buf, (e: any) => e ? rej(e) : res({ bytes: buf.length }))))
      }
      case 'disconnect': return this.teardown('client-disconnect')
    }
  }

  startShell(rows: number, cols: number) {
    if (!this.conn || this.shellStream || this.status !== 'ready') return
    this.conn.shell({ rows, cols, term: 'xterm-256color' } as any, (err: any, stream: any) => {
      if (err) {
        this.broadcast({ type: 'error', code: 'shell-open', message: err.message })
        return
      }
      this.shellStream = stream
      const onData = (d: Buffer) => {
        const frame = JSON.stringify({ type: 'terminal.output', data: d.toString('base64') })
        this.outputLog.push(frame)
        if (this.outputLog.length > this.outputLogMax) this.outputLog.shift()
        for (const ws of this.sockets) { try { ws.send(frame) } catch {} }
      }
      stream.on('data', onData)
      stream.stderr.on('data', onData)
      stream.on('close', (code: number) => {
        this.broadcast({ type: 'terminal.close', code })
        this.shellStream = null
        this.teardown('shell-closed')
      })
      this.broadcast({ type: 'terminal.opened', rows, cols })
    })
  }

  async sftpOp(msg: any, fn: (sftp: any) => Promise<any>) {
    try {
      const sftp = await this.getSftp()
      const result = await fn(sftp)
      this.broadcast({ type: 'sftp.result', requestId: msg.requestId, ok: true, ...result })
    } catch (e: any) {
      this.broadcast({ type: 'sftp.result', requestId: msg.requestId, ok: false, error: e?.message || String(e), code: e?.code })
    }
  }

  getSftp(): Promise<any> {
    if (this.sftpHandle) return Promise.resolve(this.sftpHandle)
    return new Promise((res, rej) => this.conn.sftp((e: any, sftp: any) => {
      if (e) return rej(e)
      this.sftpHandle = sftp
      res(sftp)
    }))
  }

  teardown(reason: string) {
    if (this.status === 'closed') return
    this.status = 'closed'
    this.closedReason = reason
    if (this.graceTimer) { clearTimeout(this.graceTimer); this.graceTimer = null }
    this.broadcast({ type: 'status', status: 'closed', reason })
    for (const ws of this.sockets) { try { ws.close(1000, reason) } catch {} }
    this.sockets.clear()
    if (this.shellStream) { try { this.shellStream.end() } catch {} this.shellStream = null }
    this.sftpHandle = null
    if (this.conn) { try { this.conn.end() } catch {} this.conn = null }
    this.log(`teardown: ${reason}`)
  }
}

// ---------------------------------------------------------------------------
// Hono app (router)

const app = new Hono<{ Bindings: Env }>()

app.get('/api/health', (c) => c.json({ ok: true, spike: '008-durable-object' }))

app.post('/api/sessions', async (c) => {
  const body = await c.req.json<{
    host: string; port: number; username: string;
    password?: string; privateKey?: string; graceMs?: number;
  }>()
  const id = c.env.SSH_SESSION.newUniqueId()
  const stub = c.env.SSH_SESSION.get(id)
  const resp = await stub.fetch('https://do/create', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
  const data = await resp.json<any>()
  if (!data.ok) return c.json(data, resp.status as any)
  return c.json({ ok: true, sessionId: id.toString(), graceMs: data.graceMs })
})

app.get('/ws/session/:id', async (c) => {
  const id = c.env.SSH_SESSION.idFromString(c.req.param('id'))
  const stub = c.env.SSH_SESSION.get(id)
  return stub.fetch('https://do/attach', {
    headers: { Upgrade: c.req.header('Upgrade') || '' },
  })
})

app.get('/api/sessions/:id/state', async (c) => {
  const id = c.env.SSH_SESSION.idFromString(c.req.param('id'))
  const stub = c.env.SSH_SESSION.get(id)
  return stub.fetch('https://do/state')
})

export default app
