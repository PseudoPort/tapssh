// Node-net.Socket-like duplex over Cloudflare TCP socket.
// Required by ssh2.Client.connect({ sock }). Validated through spikes 001-007.

import { connect } from 'cloudflare:sockets'
import { EventEmitter } from 'node:events'
import { Buffer } from 'node:buffer'

export class CFSockAdapter extends EventEmitter {
  socket: any
  writer: WritableStreamDefaultWriter<Uint8Array>
  reader: ReadableStreamDefaultReader<Uint8Array>
  writable = true
  readable = true
  destroyed = false
  pumpStarted = false
  buffered: Buffer[] = []
  // ssh2 isWritable() expects this shape from a Node Readable.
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

  setNoDelay() {
    return this
  }
  setKeepAlive() {
    return this
  }
  setTimeout() {
    return this
  }
  unref() {
    return this
  }
  ref() {
    return this
  }

  /** ssh2 calls sock.connect({host,port,...}); we are already connected. */
  connect(_opts: any, cb?: () => void) {
    if (typeof cb === 'function') queueMicrotask(cb)
    return this
  }
  pause() {
    return this
  }
  resume() {
    return this
  }
  pipe(dest: any) {
    return dest
  }
  removeAllListeners(ev?: string) {
    super.removeAllListeners(ev)
    return this
  }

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
      data instanceof Uint8Array
        ? data
        : typeof data === 'string'
          ? new TextEncoder().encode(data)
          : new Uint8Array(data)
    this.writer.write(u8).then(
      () => cb && cb(null),
      (err) => cb && cb(err),
    )
    return true
  }

  end(data?: any, _enc?: any, cb?: () => void) {
    const finish = () =>
      this.writer.close().then(
        () => cb && cb(),
        () => cb && cb(),
      )
    if (data) this.write(data, _enc, finish)
    else finish()
    return this
  }

  destroy(err?: any) {
    try {
      this.socket.close()
    } catch {}
    this._closed(err)
    return this
  }
}
