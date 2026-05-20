/**
 * SFTP client over the TapSSH WebSocket protocol.
 *
 * Opens its own WebSocket to /ws/session/:id and correlates request/response
 * by `requestId`. Methods return Promises that resolve with typed results or
 * reject with an Error carrying the worker's `code` if any.
 *
 * The worker broadcasts every message to every attached socket, so this
 * connection will *also* receive terminal.* events. They're ignored here.
 */

import type { ClientMessage, ServerMessage, SftpEntry, SftpStat } from '@tapssh/shared'

type Pending = {
  resolve: (value: any) => void
  reject: (err: Error) => void
}

export type SftpClientEvent = 'connected' | 'closed'

export class SftpClient {
  private ws: WebSocket | null = null
  private pending = new Map<string, Pending>()
  private listeners = new Map<SftpClientEvent, Set<() => void>>()
  private connectPromise: Promise<void> | null = null
  private reqCounter = 0

  constructor(private readonly sessionId: string) {}

  on(event: SftpClientEvent, fn: () => void): () => void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)!.add(fn)
    return () => this.listeners.get(event)?.delete(fn)
  }

  private emit(event: SftpClientEvent) {
    this.listeners.get(event)?.forEach((fn) => {
      try { fn() } catch {}
    })
  }

  connect(): Promise<void> {
    if (this.connectPromise) return this.connectPromise
    this.connectPromise = new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(`${proto}//${location.host}/ws/session/${this.sessionId}`)
      this.ws = ws
      ws.binaryType = 'arraybuffer'
      ws.addEventListener('open', () => {
        this.emit('connected')
        resolve()
      })
      ws.addEventListener('error', () => {
        if (this.pending.size === 0) reject(new Error('sftp websocket failed to open'))
      })
      ws.addEventListener('close', () => {
        this.emit('closed')
        // Reject anything still pending so callers don't hang forever.
        this.pending.forEach((p) => {
          p.reject(new Error('connection closed'))
        })
        this.pending.clear()
      })
      ws.addEventListener('message', (ev) => {
        let msg: ServerMessage
        try {
          const text =
            typeof ev.data === 'string'
              ? ev.data
              : new TextDecoder().decode(ev.data as ArrayBuffer)
          msg = JSON.parse(text) as ServerMessage
        } catch {
          return
        }
        if (msg.type !== 'sftp.result') return
        const pending = this.pending.get(msg.requestId)
        if (!pending) return
        this.pending.delete(msg.requestId)
        if (msg.ok) pending.resolve(msg)
        else pending.reject(asError((msg as any).error, (msg as any).code))
      })
    })
    return this.connectPromise
  }

  close(): void {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      try { this.ws.close() } catch {}
    }
    this.ws = null
    this.connectPromise = null
  }

  private nextId(): string {
    this.reqCounter++
    return `r${Date.now().toString(36)}${this.reqCounter}`
  }

  private send<T>(msg: ClientMessage & { requestId: string }, timeoutMs = 15_000): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('sftp client not connected'))
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.requestId)
        reject(new Error(`sftp ${msg.type} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(msg.requestId, {
        resolve: (v) => { clearTimeout(timer); resolve(v as T) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      this.ws!.send(JSON.stringify(msg))
    })
  }

  async list(path: string): Promise<{ path: string; entries: SftpEntry[] }> {
    const requestId = this.nextId()
    const r = await this.send<Extract<ServerMessage, { type: 'sftp.result'; ok: true; op: 'list' }>>(
      { type: 'sftp.list', requestId, path },
    )
    return { path: r.path, entries: r.entries }
  }

  async read(
    path: string,
    encoding: 'utf8' | 'base64' = 'utf8',
  ): Promise<{ content: string; bytes: number; encoding: 'utf8' | 'base64' }> {
    const requestId = this.nextId()
    const r = await this.send<Extract<ServerMessage, { type: 'sftp.result'; ok: true; op: 'read' }>>(
      { type: 'sftp.read', requestId, path, encoding },
      30_000,
    )
    return { content: r.content, bytes: r.bytes, encoding: r.encoding }
  }

  async write(
    path: string,
    content: string,
    encoding: 'utf8' | 'base64' = 'utf8',
  ): Promise<{ bytes: number }> {
    const requestId = this.nextId()
    const r = await this.send<Extract<ServerMessage, { type: 'sftp.result'; ok: true; op: 'write' }>>(
      { type: 'sftp.write', requestId, path, content, encoding },
      30_000,
    )
    return { bytes: r.bytes }
  }

  /**
   * Atomic write: write to <path>.tmp.tapssh first, then rename onto <path>.
   *
   * Standard SFTP v3 rename refuses to overwrite an existing file, so we try
   * the OpenSSH `posix-rename@openssh.com` extension first (atomic + clobber).
   * If the server doesn't expose it (rare in 2026 OpenSSH builds, but possible
   * with some embedded servers), we fall back to unlink-then-rename — not
   * fully atomic but consistent enough for an editor save and far better than
   * the alternative of a half-written file.
   */
  async writeAtomic(
    path: string,
    content: string,
    encoding: 'utf8' | 'base64' = 'utf8',
  ): Promise<{ bytes: number }> {
    const tmp = path + '.tmp.tapssh'
    const w = await this.write(tmp, content, encoding)
    try {
      try {
        await this.posixRename(tmp, path)
      } catch (err: any) {
        // Fallback when the server lacks posix-rename. SFTP v3 rename can't
        // overwrite, so unlink the existing target first.
        const code = err?.code
        const msg: string = err?.message || ''
        const lacksExt =
          code === 'NO_EXT' ||
          /not supported/i.test(msg) ||
          /op_unsupported/i.test(msg) ||
          /failure/i.test(msg)
        if (!lacksExt) throw err
        try { await this.unlink(path) } catch { /* target may not exist yet */ }
        await this.rename(tmp, path)
      }
    } catch (err) {
      try { await this.unlink(tmp) } catch {}
      throw err
    }
    return w
  }

  async rename(from: string, to: string): Promise<void> {
    const requestId = this.nextId()
    await this.send<unknown>({ type: 'sftp.rename', requestId, from, to })
  }

  /**
   * OpenSSH posix-rename — atomic and overwrites the target file. Falls back
   * with a typed error (`code === 'NO_EXT'`) when the server doesn't expose
   * the extension. SftpClient.writeAtomic handles that fallback.
   */
  async posixRename(from: string, to: string): Promise<void> {
    const requestId = this.nextId()
    await this.send<unknown>({ type: 'sftp.posixRename', requestId, from, to })
  }

  async unlink(path: string): Promise<void> {
    const requestId = this.nextId()
    await this.send<unknown>({ type: 'sftp.unlink', requestId, path })
  }

  async mkdir(path: string): Promise<void> {
    const requestId = this.nextId()
    await this.send<unknown>({ type: 'sftp.mkdir', requestId, path })
  }

  async rmdir(path: string): Promise<void> {
    const requestId = this.nextId()
    await this.send<unknown>({ type: 'sftp.rmdir', requestId, path })
  }

  async stat(path: string): Promise<SftpStat> {
    const requestId = this.nextId()
    const r = await this.send<Extract<ServerMessage, { type: 'sftp.result'; ok: true; op: 'stat' }>>(
      { type: 'sftp.stat', requestId, path },
    )
    return r.stat
  }
}

function asError(message: string, code?: number | string): Error {
  const err = new Error(message)
  if (code !== undefined) (err as any).code = code
  return err
}
