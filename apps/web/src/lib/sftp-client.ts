/**
 * SFTP over the TapSSH WebSocket protocol.
 *
 * Files has a WebSocket of its own, opened by the first request and again by
 * the next one after it dropped. File contents travel in pieces, several at a
 * time, and there is no limit on how long a transfer takes as long as
 * something keeps arriving.
 */

import { FILE_CHUNK_BYTES } from '@tapssh/shared'
import type {
  FileStat,
  FileVersion,
  ServerMessage,
  SftpEntry,
  SftpErrorCode,
  SftpReply,
  SftpRequest,
} from '@tapssh/shared'
import { base64ToBytes, bytesToBase64 } from './base64'
import { sessionSocketUrl } from './session-api'

/** Pieces on their way at the same time, so that a slow round trip matters less. */
const PIECES_IN_FLIGHT = 8
/** While waiting for an answer: when to ask for a sign of life, and when to give up. */
const PING_AFTER_MS = 5_000
const LOST_AFTER_MS = 25_000
/** The latter for someone who just came back and is looking at the screen. */
const LOST_AFTER_WAKE_MS = 10_000
const WATCH_INTERVAL_MS = 2_500
/** Finished parts of a download go into a Blob, which the browser can keep on disk. */
const BLOB_PART_BYTES = 8 * 1024 * 1024

export class SftpError extends Error {
  constructor(
    readonly code: SftpErrorCode | 'connection-lost' | 'too-big',
    message: string,
    /** For 'too-big'. */
    readonly size = 0,
  ) {
    super(message)
  }
}

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

export interface TransferOptions {
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

type WithoutId<T> = T extends unknown ? Omit<T, 'requestId'> : never
type Reply<Op extends SftpReply['op']> = Extract<SftpReply, { op: Op }>

export class SftpClient {
  private connection: Connection | null = null
  private closed = false

  constructor(private readonly sessionId: string) {}

  /** Allows requests again after `close()`. */
  open(): void {
    this.closed = false
  }

  /**
   * Drops the connection. Requests fail from now on, because a connection that
   * nobody closes would keep the session running for good.
   */
  close(): void {
    this.closed = true
    this.connection?.close()
  }

  /** Call when the page comes back into view or online: the connection may be dead. */
  wake(): void {
    this.connection?.wake()
  }

  /** A relative path starts in the home folder. Resolves to the absolute one. */
  async list(path: string): Promise<{ path: string; entries: SftpEntry[] }> {
    return this.retry((c) => c.request<'list'>({ type: 'sftp.list', path }))
  }

  async stat(path: string): Promise<FileStat> {
    const { stat } = await this.retry((c) => c.request<'stat'>({ type: 'sftp.stat', path }))
    return stat
  }

  async rename(from: string, to: string): Promise<void> {
    await this.connect().request({ type: 'sftp.rename', from, to })
  }

  async unlink(path: string): Promise<void> {
    await this.connect().request({ type: 'sftp.unlink', path })
  }

  async mkdir(path: string): Promise<void> {
    await this.connect().request({ type: 'sftp.mkdir', path })
  }

  async rmdir(path: string): Promise<void> {
    await this.connect().request({ type: 'sftp.rmdir', path })
  }

  /** `stat` describes the file as it was just before reading began. */
  readFile(
    path: string,
    options: TransferOptions & { maxBytes: number },
  ): Promise<{ blob: Blob; stat: FileStat }> {
    return this.retry((connection) => download(connection, path, options))
  }

  /**
   * The file only changes once everything has arrived, and keeps its owner and
   * permissions. When this fails with 'connection-lost', it may have been written.
   */
  async writeFile(
    path: string,
    bytes: Uint8Array,
    options: TransferOptions & {
      /** 'fail' throws 'exists' instead of replacing a file. */
      ifExists: 'replace' | 'fail'
      /** Throws 'changed' unless the file still looks like this. */
      expect?: FileVersion
    },
  ): Promise<FileStat> {
    return upload(this.connect(), path, bytes, options)
  }

  private connect(): Connection {
    if (this.closed) throw connectionLost()
    if (!this.connection?.usable) this.connection = new Connection(this.sessionId)
    return this.connection
  }

  /**
   * A phone that was put away comes back with a dead connection, and the first
   * request finds out. Only for requests that change nothing.
   */
  private async retry<T>(attempt: (connection: Connection) => Promise<T>): Promise<T> {
    try {
      return await attempt(this.connect())
    } catch (err) {
      if (!(err instanceof SftpError) || err.code !== 'connection-lost') throw err
      return attempt(this.connect())
    }
  }
}

// ───────── Transfers ─────────

async function download(
  connection: Connection,
  path: string,
  { maxBytes, onProgress, signal }: TransferOptions & { maxBytes: number },
): Promise<{ blob: Blob; stat: FileStat }> {
  const handle = crypto.randomUUID()
  const pieces: Promise<Reply<'read'>>[] = []
  let nextOffset = 0
  const requestPiece = () => {
    pieces.push(
      handled(
        connection.request<'read'>({
          type: 'sftp.read',
          handle,
          offset: nextOffset,
          length: FILE_CHUNK_BYTES,
        }),
      ),
    )
    nextOffset += FILE_CHUNK_BYTES
  }

  const opening = connection.request<'open'>({ type: 'sftp.open', handle, path })
  requestPiece() // Together with the open, so a small file takes a single round trip.
  try {
    const { stat } = await untilAborted(opening, signal)
    if (stat.size > maxBytes) throw new SftpError('too-big', 'This file is too big', stat.size)

    let blob = new Blob()
    let part: Uint8Array<ArrayBuffer>[] = []
    let partSize = 0
    for (;;) {
      // Keep asking past the size that was reported: a log may have grown, and
      // files under /proc claim to be empty. Just not for several pieces at once.
      while (
        pieces.length === 0 ||
        (pieces.length < PIECES_IN_FLIGHT && nextOffset < stat.size)
      ) {
        requestPiece()
      }
      const { data, eof } = await untilAborted(pieces.shift()!, signal)
      const bytes = base64ToBytes(data)
      part.push(bytes)
      partSize += bytes.length
      const received = blob.size + partSize
      if (received > maxBytes) throw new SftpError('too-big', 'This file is too big', received)
      if (eof || partSize >= BLOB_PART_BYTES) {
        blob = new Blob([blob, ...part])
        part = []
        partSize = 0
      }
      onProgress?.(received, stat.size)
      if (eof) return { blob, stat }
    }
  } finally {
    handled(connection.request({ type: 'sftp.close', handle }))
  }
}

async function upload(
  connection: Connection,
  path: string,
  bytes: Uint8Array,
  {
    ifExists,
    expect,
    onProgress,
    signal,
  }: TransferOptions & { ifExists: 'replace' | 'fail'; expect?: FileVersion },
): Promise<FileStat> {
  const handle = crypto.randomUUID()
  const creating = handled(
    connection.request({ type: 'sftp.create', handle, path, ifExists, expect }),
  )
  const pieces: Promise<number>[] = []
  try {
    // Don't send much only to hear that the name is taken.
    if (bytes.length > FILE_CHUNK_BYTES) await untilAborted(creating, signal)
    for (let offset = 0; offset < bytes.length; offset += FILE_CHUNK_BYTES) {
      const piece = bytes.subarray(offset, offset + FILE_CHUNK_BYTES)
      const writing = connection.request({
        type: 'sftp.write',
        handle,
        data: bytesToBase64(piece),
      })
      pieces.push(handled(writing.then(() => offset + piece.length)))
      if (pieces.length < PIECES_IN_FLIGHT) continue
      onProgress?.(await untilAborted(pieces.shift()!, signal), bytes.length)
    }
    await untilAborted(creating, signal)
    for (const piece of pieces) onProgress?.(await untilAborted(piece, signal), bytes.length)
    // Now that everything is there, put it in place. There is no stopping this.
    return (await connection.request<'commit'>({ type: 'sftp.commit', handle })).stat
  } finally {
    // Before the commit this throws away what was sent, after it this does nothing.
    handled(connection.request({ type: 'sftp.close', handle }))
  }
}

/** Marks a promise whose failure is dealt with elsewhere, or doesn't matter. */
function handled<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {})
  return promise
}

function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

// ───────── Connection ─────────

/** One WebSocket. Once lost it stays lost. */
class Connection {
  usable = true
  private readonly ws: WebSocket
  private readonly waiting = new Map<
    string,
    { resolve: (reply: any) => void; reject: (err: Error) => void }
  >()
  private unsent: string[] = []
  private requestCount = 0
  /** For how long nothing was heard while an answer was due. */
  private silenceMs = 0
  private watch: ReturnType<typeof setInterval> | undefined

  constructor(sessionId: string) {
    this.ws = new WebSocket(sessionSocketUrl(sessionId, { view: 'files' }))
    this.ws.onopen = () => {
      for (const message of this.unsent.splice(0)) this.ws.send(message)
    }
    this.ws.onmessage = (ev) => this.onMessage(JSON.parse(ev.data) as ServerMessage)
    this.ws.onclose = () => this.close()
  }

  request<Op extends SftpReply['op'] = 'done'>(
    request: WithoutId<SftpRequest>,
  ): Promise<Reply<Op>> {
    return new Promise((resolve, reject) => {
      if (!this.usable) return reject(connectionLost())
      if (this.waiting.size === 0) this.startWatch()
      const requestId = String(++this.requestCount)
      this.waiting.set(requestId, { resolve, reject })
      this.send({ ...request, requestId })
    })
  }

  wake(): void {
    // Without anything to lose, starting over is quicker than finding out.
    if (this.waiting.size === 0) return this.close()
    this.silenceMs = Math.max(this.silenceMs, LOST_AFTER_MS - LOST_AFTER_WAKE_MS)
    this.send({ type: 'ping' })
  }

  close(): void {
    if (!this.usable) return
    this.usable = false
    clearInterval(this.watch)
    this.ws.onopen = this.ws.onmessage = this.ws.onclose = null
    this.ws.close()
    for (const { reject } of this.waiting.values()) reject(connectionLost())
    this.waiting.clear()
  }

  private send(message: SftpRequest | { type: 'ping' }): void {
    const text = JSON.stringify(message)
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(text)
    else this.unsent.push(text)
  }

  private onMessage(msg: ServerMessage): void {
    this.silenceMs = 0
    if (msg.type !== 'sftp.result') return
    const waiter = this.waiting.get(msg.requestId)
    if (!waiter) return
    this.waiting.delete(msg.requestId)
    if (this.waiting.size === 0) clearInterval(this.watch)
    if (msg.ok) waiter.resolve(msg)
    else waiter.reject(new SftpError(msg.code, msg.error))
  }

  /** A slow server still answers a ping. A connection that died without a word doesn't. */
  private startWatch(): void {
    this.silenceMs = 0
    clearInterval(this.watch)
    this.watch = setInterval(() => {
      // Added up rather than read from the clock: a phone that sleeps stops the
      // page, and that time says nothing about the connection.
      this.silenceMs += WATCH_INTERVAL_MS
      if (this.silenceMs > LOST_AFTER_MS) this.close()
      else if (this.silenceMs >= PING_AFTER_MS) this.send({ type: 'ping' })
    }, WATCH_INTERVAL_MS)
  }
}

function connectionLost(): SftpError {
  return new SftpError('connection-lost', 'The connection dropped. Check your network and try again.')
}
