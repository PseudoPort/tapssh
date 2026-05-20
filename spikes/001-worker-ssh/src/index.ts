import { Hono } from 'hono'
import { connect } from 'cloudflare:sockets'
import { EventEmitter } from 'node:events'
import { Buffer } from 'node:buffer'
// @ts-ignore - ssh2 has no types in spike
import ssh2 from 'ssh2'

const app = new Hono()

const TARGET_HOST = '203.0.113.42'
const TARGET_PORT = 2248

class CFSockAdapter extends EventEmitter {
  socket: any
  writer: WritableStreamDefaultWriter<Uint8Array>
  reader: ReadableStreamDefaultReader<Uint8Array>
  writable = true
  readable = true
  destroyed = false
  pumpStarted = false
  buffered: Buffer[] = []
  // ssh2 isWritable() expects this shape from a node Readable.
  _readableState = { ended: false }
  _writableState = { ended: false, finished: false }

  constructor(host: string, port: number) {
    super()
    this.socket = connect({ hostname: host, port })
    this.writer = this.socket.writable.getWriter()
    this.reader = this.socket.readable.getReader()
    queueMicrotask(() => {
      this.emit('connect')
    })
    this.socket.closed
      .then(() => this._closed(undefined))
      .catch((err: any) => this._closed(err))
  }
  on(event: string | symbol, listener: (...args: any[]) => void) {
    super.on(event, listener)
    if (event === 'data' && !this.pumpStarted) {
      this.pumpStarted = true
      // Flush any data buffered before listener attached.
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
  removeAllListeners(ev?: string) {
    super.removeAllListeners(ev)
    return this
  }
  async _startReadPump() {
    try {
      while (!this.destroyed) {
        const { value, done } = await this.reader.read()
        if (done) break
        if (value && value.byteLength) {
          ;(this as any).bytesRead = ((this as any).bytesRead || 0) + value.byteLength
          ;(this as any).readCount = ((this as any).readCount || 0) + 1
          this.emit('data', Buffer.from(value))
        }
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
    ;(this as any).bytesWritten = ((this as any).bytesWritten || 0) + u8.byteLength
    ;(this as any).writeCount = ((this as any).writeCount || 0) + 1
    this.writer.write(u8).then(
      () => cb && cb(null),
      (err) => cb && cb(err),
    )
    return true
  }
  end(data?: any, _enc?: any, cb?: () => void) {
    const finish = () => {
      this.writer.close().then(
        () => cb && cb(),
        () => cb && cb(),
      )
    }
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

app.get('/api/raw-probe', async (c) => {
  const started = Date.now()
  const log: string[] = []
  try {
    const socket = connect({ hostname: TARGET_HOST, port: TARGET_PORT })
    const reader = socket.readable.getReader()
    const writer = socket.writable.getWriter()
    log.push('connected')

    const b1 = await reader.read()
    log.push('read1 done=' + b1.done + ' len=' + (b1.value?.byteLength || 0))

    await writer.write(new TextEncoder().encode('SSH-2.0-tapssh-probe\r\n'))
    log.push('sent banner')

    // Send a minimal KEXINIT (just to provoke server response). We use a 'guess none'
    // KEXINIT that the server will reject, but we want to see bytes flow.
    // Actually simpler: just read 4 more chunks with a wall-clock timeout.
    const reads: any[] = []
    for (let i = 0; i < 5; i++) {
      const r = await reader.read()
      reads.push({ i, done: r.done, len: r.value?.byteLength || 0 })
      if (r.done) break
      if (i === 0) break // server should send KEXINIT first; if not, log and bail
    }
    log.push('reads ' + JSON.stringify(reads))
    try { await socket.close() } catch {}
    return c.json({ ok: true, elapsedMs: Date.now() - started, log })
  } catch (err: any) {
    return c.json({ ok: false, elapsedMs: Date.now() - started, log, error: err?.message || String(err) }, 500)
  }
})

app.get('/api/health', (c) => c.json({ ok: true, spike: '001-worker-ssh' }))

app.get('/api/crypto-caps', async (c) => {
  const crypto = await import('node:crypto')
  return c.json({
    diffieHellman: typeof (crypto as any).diffieHellman === 'function',
    generateKeyPairSync: typeof (crypto as any).generateKeyPairSync === 'function',
    createPublicKey: typeof (crypto as any).createPublicKey === 'function',
    sign: typeof (crypto as any).sign === 'function',
    createCipheriv: typeof (crypto as any).createCipheriv === 'function',
    createHmac: typeof (crypto as any).createHmac === 'function',
    createHash: typeof (crypto as any).createHash === 'function',
    getCiphers: (() => { try { return (crypto as any).getCiphers().slice(0, 30) } catch { return null } })(),
    getHashes: (() => { try { return (crypto as any).getHashes().slice(0, 30) } catch { return null } })(),
  })
})

app.post('/api/ssh/exec', async (c) => {
  const body = await c.req.json<{
    host?: string
    port?: number
    username: string
    password?: string
    privateKey?: string
    command?: string
  }>()
  const host = body.host || TARGET_HOST
  const port = body.port || TARGET_PORT
  const command = body.command || 'echo hello-from-tapssh && uname -a && id'

  return new Promise<Response>((resolve) => {
    const conn = new ssh2.Client()
    const log: string[] = []
    let stdout = ''
    let stderr = ''
    let banner = ''
    let handshake: any = null
    const started = Date.now()
    let done = false

    const finish = (status: number, payload: Record<string, any>) => {
      if (done) return
      done = true
      try { conn.end() } catch {}
      resolve(c.json({
        elapsedMs: Date.now() - started,
        log,
        banner,
        handshake,
        stdout,
        stderr,
        sockStats: {
          bytesRead: (sock as any)?.bytesRead,
          readCount: (sock as any)?.readCount,
          bytesWritten: (sock as any)?.bytesWritten,
          writeCount: (sock as any)?.writeCount,
        },
        ...payload,
      }, status as any))
    }

    let sock: CFSockAdapter
    try {
      sock = new CFSockAdapter(host, port)
    } catch (err: any) {
      return finish(500, { ok: false, error: 'connect failed: ' + (err?.message || err) })
    }

    sock.on('error', (err: any) => log.push('sock error: ' + (err?.message || err)))

    conn.on('banner', (b: string) => { banner = b })
    conn.on('handshake', (h: any) => {
      handshake = { kex: h.kex, srvHostKey: h.srvHostKey, cs: h.cs?.cipher, sc: h.sc?.cipher }
      log.push('handshake ok')
    })
    conn.on('error', (err: any) => {
      log.push('client error: ' + (err?.message || err))
      finish(500, { ok: false, error: err?.message || String(err), level: err?.level })
    })
    conn.on('ready', () => {
      log.push('ready')
      conn.exec(command, (err: any, stream: any) => {
        if (err) return finish(500, { ok: false, error: 'exec error: ' + err.message })
        stream.on('close', (code: number, signal: string) => {
          log.push(`stream close code=${code} signal=${signal}`)
          finish(200, { ok: true, exitCode: code, signal })
        })
        stream.on('data', (d: Buffer) => { stdout += d.toString() })
        stream.stderr.on('data', (d: Buffer) => { stderr += d.toString() })
      })
    })

    const cfg: any = {
      host,
      port,
      username: body.username,
      sock,
      readyTimeout: 15000,
      // Spike 002: pin cipher to AES-CTR (no auth-tag dependency) and use HMAC-ETM,
      // both confirmed available via Workers nodejs_compat (createCipheriv + createHmac).
      algorithms: {
        cipher: ['aes128-ctr', 'aes192-ctr', 'aes256-ctr'],
        hmac: [
          'hmac-sha2-256-etm@openssh.com',
          'hmac-sha2-512-etm@openssh.com',
          'hmac-sha2-256',
          'hmac-sha2-512',
        ],
      },
      debug: (msg: string) => {
        // Do not log auth payloads.
        if (/USERAUTH_REQUEST.*password/i.test(msg)) {
          if (log.length < 200) log.push('Outbound: Sending USERAUTH_REQUEST (password) [redacted]')
          return
        }
        if (log.length < 200) log.push(msg)
      },
    }
    if (body.password) cfg.password = body.password
    if (body.privateKey) cfg.privateKey = body.privateKey
    try {
      conn.connect(cfg)
    } catch (err: any) {
      finish(500, { ok: false, error: 'connect throw: ' + (err?.message || err) })
    }
  })
})

app.post('/api/ssh/shell', async (c) => {
  const body = await c.req.json<{
    host?: string
    port?: number
    username: string
    password?: string
    privateKey?: string
    rows?: number
    cols?: number
    script?: Array<
      | { type: 'send'; data: string; delayMs?: number }
      | { type: 'resize'; rows: number; cols: number; delayMs?: number }
      | { type: 'wait'; delayMs: number }
    >
  }>()

  const host = body.host || TARGET_HOST
  const port = body.port || TARGET_PORT
  const rows = body.rows ?? 24
  const cols = body.cols ?? 80
  const script = body.script ?? [
    { type: 'wait', delayMs: 400 },
    { type: 'send', data: 'echo tapssh-006-pty\n', delayMs: 200 },
    { type: 'send', data: 'tput cols && tput lines\n', delayMs: 200 },
    { type: 'resize', rows: 30, cols: 100, delayMs: 200 },
    { type: 'send', data: 'tput cols && tput lines\n', delayMs: 200 },
    { type: 'send', data: 'id\n', delayMs: 200 },
    { type: 'send', data: 'exit\n', delayMs: 200 },
  ]

  return new Promise<Response>((resolve) => {
    const conn = new ssh2.Client()
    const log: string[] = []
    let buf = ''
    let exitCode: number | undefined
    let signal: string | undefined
    const events: any[] = []
    const started = Date.now()
    let done = false

    const finish = (status: number, payload: Record<string, any>) => {
      if (done) return
      done = true
      try { conn.end() } catch {}
      // Strip ANSI escapes for readability.
      const stripped = buf.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1B\][^\x07]*\x07/g, '')
      resolve(c.json({
        elapsedMs: Date.now() - started,
        log,
        events,
        rawLength: buf.length,
        transcript: stripped,
        exitCode,
        signal,
        ...payload,
      }, status as any))
    }

    let sock: CFSockAdapter
    try {
      sock = new CFSockAdapter(host, port)
    } catch (err: any) {
      return finish(500, { ok: false, error: 'connect failed: ' + (err?.message || err) })
    }
    sock.on('error', (err: any) => log.push('sock error: ' + (err?.message || err)))

    conn.on('error', (err: any) => {
      log.push('client error: ' + (err?.message || err))
      finish(500, { ok: false, error: err?.message || String(err), level: err?.level })
    })

    conn.on('ready', () => {
      log.push('ready')
      conn.shell({ rows, cols, term: 'xterm-256color' } as any, (err: any, stream: any) => {
        if (err) return finish(500, { ok: false, error: 'shell error: ' + err.message })
        events.push({ t: Date.now() - started, kind: 'shell-open', rows, cols })

        stream.on('data', (d: Buffer) => {
          buf += d.toString('utf8')
        })
        stream.stderr.on('data', (d: Buffer) => {
          buf += d.toString('utf8')
        })
        stream.on('close', (code: number, sig: string) => {
          exitCode = code
          signal = sig
          events.push({ t: Date.now() - started, kind: 'close', code, sig })
          finish(200, { ok: true })
        })

        // Run scripted steps sequentially.
        ;(async () => {
          for (const step of script) {
            const delay = (step as any).delayMs ?? 0
            if (delay > 0) await new Promise((r) => setTimeout(r, delay))
            if ((step as any).type === 'send') {
              const data: string = (step as any).data
              events.push({ t: Date.now() - started, kind: 'send', bytes: data.length, preview: data.replace(/\n/g, '\\n') })
              stream.write(data)
            } else if ((step as any).type === 'resize') {
              const r2 = (step as any).rows
              const c2 = (step as any).cols
              try {
                stream.setWindow(r2, c2, 0, 0)
                events.push({ t: Date.now() - started, kind: 'resize', rows: r2, cols: c2 })
              } catch (e: any) {
                events.push({ t: Date.now() - started, kind: 'resize-error', error: e?.message || String(e) })
              }
            } else if ((step as any).type === 'wait') {
              events.push({ t: Date.now() - started, kind: 'wait', delayMs: delay })
            }
          }
          // Safety: force-close after a few seconds even if remote did not exit.
          setTimeout(() => {
            if (!done) {
              events.push({ t: Date.now() - started, kind: 'force-close' })
              try { stream.end() } catch {}
              try { conn.end() } catch {}
              finish(200, { ok: true, forced: true })
            }
          }, 6000)
        })()
      })
    })

    const cfg: any = {
      host,
      port,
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
      debug: (msg: string) => {
        if (/USERAUTH_REQUEST.*password/i.test(msg)) {
          if (log.length < 200) log.push('Outbound: Sending USERAUTH_REQUEST (password) [redacted]')
          return
        }
        if (log.length < 300) log.push(msg)
      },
    }
    if (body.password) cfg.password = body.password
    if (body.privateKey) cfg.privateKey = body.privateKey
    try {
      conn.connect(cfg)
    } catch (err: any) {
      finish(500, { ok: false, error: 'connect throw: ' + (err?.message || err) })
    }
  })
})

app.post('/api/ssh/sftp', async (c) => {
  const body = await c.req.json<{
    host?: string
    port?: number
    username: string
    password?: string
    privateKey?: string
    steps: Array<any>
  }>()

  const host = body.host || TARGET_HOST
  const port = body.port || TARGET_PORT
  const steps = Array.isArray(body.steps) ? body.steps : []

  return new Promise<Response>((resolve) => {
    const conn = new ssh2.Client()
    const log: string[] = []
    const results: any[] = []
    const started = Date.now()
    let done = false

    const finish = (status: number, payload: Record<string, any>) => {
      if (done) return
      done = true
      try { conn.end() } catch {}
      resolve(c.json({
        elapsedMs: Date.now() - started,
        log,
        results,
        ...payload,
      }, status as any))
    }

    let sock: CFSockAdapter
    try {
      sock = new CFSockAdapter(host, port)
    } catch (err: any) {
      return finish(500, { ok: false, error: 'connect failed: ' + (err?.message || err) })
    }
    sock.on('error', (err: any) => log.push('sock error: ' + (err?.message || err)))

    conn.on('error', (err: any) => {
      log.push('client error: ' + (err?.message || err))
      finish(500, { ok: false, error: err?.message || String(err), level: err?.level })
    })

    conn.on('ready', () => {
      log.push('ready')
      conn.sftp((err: any, sftp: any) => {
        if (err) return finish(500, { ok: false, error: 'sftp error: ' + err.message })
        log.push('sftp opened')

        const promisify = <T,>(fn: (...args: any[]) => void): ((...args: any[]) => Promise<T>) =>
          (...args: any[]) =>
            new Promise<T>((res, rej) => {
              fn(...args, (e: any, r: T) => (e ? rej(e) : res(r)))
            })

        const realpath = promisify<string>((p: string, cb: any) => sftp.realpath(p, cb))
        const readdir = promisify<any[]>((p: string, cb: any) => sftp.readdir(p, cb))
        const readFile = (p: string): Promise<Buffer> =>
          new Promise((res, rej) => sftp.readFile(p, (e: any, d: Buffer) => e ? rej(e) : res(d)))
        const writeFile = (p: string, data: Buffer): Promise<void> =>
          new Promise((res, rej) => sftp.writeFile(p, data, (e: any) => e ? rej(e) : res()))
        const rename = (a: string, b: string): Promise<void> =>
          new Promise((res, rej) => sftp.rename(a, b, (e: any) => e ? rej(e) : res()))
        const unlink = (p: string): Promise<void> =>
          new Promise((res, rej) => sftp.unlink(p, (e: any) => e ? rej(e) : res()))
        const mkdir = (p: string): Promise<void> =>
          new Promise((res, rej) => sftp.mkdir(p, (e: any) => e ? rej(e) : res()))
        const rmdir = (p: string): Promise<void> =>
          new Promise((res, rej) => sftp.rmdir(p, (e: any) => e ? rej(e) : res()))
        const stat = (p: string): Promise<any> =>
          new Promise((res, rej) => sftp.stat(p, (e: any, s: any) => e ? rej(e) : res(s)))

        const expandHome = async (p: string): Promise<string> => {
          if (p === '~') return await realpath('.')
          if (p.startsWith('~/')) {
            const home = await realpath('.')
            return home + '/' + p.slice(2)
          }
          return p
        }

        ;(async () => {
          for (const step of steps) {
            const stepStart = Date.now()
            const op = step.op
            try {
              if (op === 'list') {
                const path = await expandHome(step.path)
                const entries = await readdir(path)
                results.push({
                  op,
                  path,
                  count: entries.length,
                  entries: entries.map((e: any) => ({
                    name: e.filename,
                    longname: e.longname,
                    size: e.attrs?.size,
                    mode: e.attrs?.mode,
                    mtime: e.attrs?.mtime,
                  })),
                  ms: Date.now() - stepStart,
                })
              } else if (op === 'stat') {
                const path = await expandHome(step.path)
                const s = await stat(path)
                results.push({
                  op, path, ms: Date.now() - stepStart,
                  size: s.size, mode: s.mode, mtime: s.mtime, atime: s.atime, isDirectory: s.isDirectory?.() ?? null,
                })
              } else if (op === 'readFile') {
                const path = await expandHome(step.path)
                const buf = await readFile(path)
                const enc = step.encoding || 'utf8'
                results.push({
                  op, path, ms: Date.now() - stepStart,
                  bytes: buf.length,
                  content: enc === 'base64' ? buf.toString('base64') : buf.toString('utf8'),
                  encoding: enc,
                })
              } else if (op === 'writeFile') {
                const path = await expandHome(step.path)
                const enc = step.encoding || 'utf8'
                const buf = enc === 'base64' ? Buffer.from(step.content, 'base64') : Buffer.from(step.content, 'utf8')
                await writeFile(path, buf)
                results.push({ op, path, bytes: buf.length, ms: Date.now() - stepStart })
              } else if (op === 'rename') {
                const from = await expandHome(step.from)
                const to = await expandHome(step.to)
                await rename(from, to)
                results.push({ op, from, to, ms: Date.now() - stepStart })
              } else if (op === 'unlink') {
                const path = await expandHome(step.path)
                await unlink(path)
                results.push({ op, path, ms: Date.now() - stepStart })
              } else if (op === 'mkdir') {
                const path = await expandHome(step.path)
                await mkdir(path)
                results.push({ op, path, ms: Date.now() - stepStart })
              } else if (op === 'rmdir') {
                const path = await expandHome(step.path)
                await rmdir(path)
                results.push({ op, path, ms: Date.now() - stepStart })
              } else {
                results.push({ op, error: 'unknown op', ms: Date.now() - stepStart })
              }
            } catch (e: any) {
              results.push({ op, args: { ...step }, error: e?.message || String(e), code: e?.code, ms: Date.now() - stepStart })
            }
          }
          finish(200, { ok: true })
        })()
      })
    })

    const cfg: any = {
      host,
      port,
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
      debug: (msg: string) => {
        if (/USERAUTH_REQUEST.*password/i.test(msg)) {
          if (log.length < 200) log.push('Outbound: Sending USERAUTH_REQUEST (password) [redacted]')
          return
        }
        if (log.length < 400) log.push(msg)
      },
    }
    if (body.password) cfg.password = body.password
    if (body.privateKey) cfg.privateKey = body.privateKey
    try {
      conn.connect(cfg)
    } catch (err: any) {
      finish(500, { ok: false, error: 'connect throw: ' + (err?.message || err) })
    }
  })
})

export default app
