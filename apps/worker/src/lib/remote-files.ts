/**
 * File access over SFTP for one attached browser.
 *
 * Reads and writes go in pieces, so that neither the size of a file nor the
 * speed of the phone's connection decides how much memory the worker needs.
 */

import { Buffer } from 'node:buffer'
import type {
  FileStat,
  FileVersion,
  SftpErrorCode,
  SftpReply,
  SftpRequest,
} from '@tapssh/shared'

export class SftpError extends Error {
  constructor(
    readonly code: SftpErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export function toSftpError(err: any): SftpError {
  if (err instanceof SftpError) return err
  // Status codes of the SFTP protocol.
  if (err?.code === 2) return new SftpError('not-found', 'No such file or directory')
  if (err?.code === 3) return new SftpError('denied', 'Permission denied')
  if (err?.code === 8) return new SftpError('unsupported', 'The server does not support this')
  const message = err?.message || String(err)
  // The catch-all code, used for a full disk and a folder that isn't empty alike.
  return new SftpError(
    'failed',
    message === 'Failure' ? 'The server refused without saying why' : message,
  )
}

/** For a tab that was opened before the last deploy, and speaks an older protocol. */
function fromOldPage(): SftpError {
  return new SftpError('unsupported', 'TapSSH was updated. Reload this page')
}

const MAX_READ_BYTES = 256 * 1024
const MAX_OPEN_FILES = 16
/** Above this, a file that is written in place is not kept in memory as a safety copy. */
const MAX_SAFETY_COPY_BYTES = 8 * 1024 * 1024
const ANSWER_TIMEOUT_MS = 60_000

/** Turns a callback into a promise that also settles when the server never answers. */
export function answered<T = void>(
  request: (done: (err?: any, result?: T) => void) => void,
  onTimeout?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new SftpError('failed', 'The server took too long to answer'))
      onTimeout?.()
    }, ANSWER_TIMEOUT_MS)
    const finish = (err?: any, result?: T) => {
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(result as T)
    }
    try {
      request(finish)
    } catch (err) {
      finish(err)
    }
  })
}

/** One SFTP request. */
function call<T = void>(
  sftp: any,
  request: (done: (err?: any, result?: T) => void) => void,
): Promise<T> {
  if (!sftp.readable) return Promise.reject(new SftpError('failed', 'The file connection closed'))
  return answered(request, () => {
    // Stuck on a dead network mount, for example. Nothing after this would be
    // answered either, so treat the channel as closed. The next one is fresh.
    sftp.end()
    sftp.push(null)
  })
}

export class RemoteFiles {
  private files = new Map<string, ReadFile | WriteFile>()
  private commits = new Set<Promise<SftpReply>>()

  constructor(private readonly channel: () => Promise<any>) {}

  async handle(request: SftpRequest): Promise<SftpReply> {
    switch (request.type) {
      case 'sftp.open':
        return this.add(request.handle, new ReadFile(this.channel(), request.path)).opened()
      case 'sftp.create':
        return this.add(
          request.handle,
          new WriteFile(this.channel(), request.path, request.ifExists, request.expect),
        ).opened()
      case 'sftp.read':
        return this.get(request.handle, ReadFile).read(request.offset, request.length)
      case 'sftp.write':
        return this.get(request.handle, WriteFile).write(Buffer.from(request.data, 'base64'))
      case 'sftp.commit': {
        const file = this.get(request.handle, WriteFile)
        this.files.delete(request.handle)
        const commit = file.commit()
        this.commits.add(commit)
        try {
          return await commit
        } finally {
          this.commits.delete(commit)
        }
      }
      case 'sftp.close': {
        const file = this.files.get(request.handle)
        this.files.delete(request.handle)
        await file?.close()
        return { op: 'done' }
      }
    }

    const sftp = await this.channel()
    switch (request.type) {
      case 'sftp.list': {
        let { path } = request
        if (!path.startsWith('/')) path = await call(sftp, (done) => sftp.realpath(path, done))
        return { op: 'list', path, entries: await list(sftp, path) }
      }
      case 'sftp.stat':
        return { op: 'stat', stat: describe(await call(sftp, (done) => sftp.stat(request.path, done))) }
      case 'sftp.rename':
        await renameToFreeName(sftp, request.from, request.to)
        return { op: 'done' }
      case 'sftp.unlink':
        await call(sftp, (done) => sftp.unlink(request.path, done))
        return { op: 'done' }
      case 'sftp.mkdir':
        await call(sftp, (done) => sftp.mkdir(request.path, done))
        return { op: 'done' }
      case 'sftp.rmdir':
        await call(sftp, (done) => sftp.rmdir(request.path, done))
        return { op: 'done' }
      default:
        throw fromOldPage()
    }
  }

  /**
   * The browser is gone: close what it was reading, drop what it hadn't
   * finished writing. Resolves once that is done and running commits are too.
   */
  async closeAll(): Promise<void> {
    const closing = [...this.files.values()].map((file) => file.close())
    this.files.clear()
    await Promise.allSettled([...closing, ...this.commits])
  }

  private add<T extends ReadFile | WriteFile>(handle: string, file: T): T {
    if (this.files.has(handle) || this.files.size >= MAX_OPEN_FILES) {
      void file.close()
      throw new SftpError('failed', 'Too many open files')
    }
    this.files.set(handle, file)
    return file
  }

  private get<T extends ReadFile | WriteFile>(
    handle: string,
    type: abstract new (...args: any[]) => T,
  ): T {
    const file = this.files.get(handle)
    if (file instanceof type) return file
    // Version 1.0.0 had no handles. It read and wrote files by their path.
    throw handle === undefined ? fromOldPage() : new SftpError('failed', 'This file is not open')
  }
}

class ReadFile {
  private readonly file: Promise<{ sftp: any; handle: Buffer; stat: FileStat }>

  constructor(channel: Promise<any>, path: string) {
    this.file = openForReading(channel, path)
    this.file.catch(() => {}) // Reported by whichever request awaits it.
  }

  async opened(): Promise<SftpReply> {
    return { op: 'open', stat: (await this.file).stat }
  }

  async read(offset: number, length: number): Promise<SftpReply> {
    const { sftp, handle } = await this.file
    const wanted = Math.min(Math.max(1, length), MAX_READ_BYTES)
    const data = await readPiece(sftp, handle, offset, wanted)
    return { op: 'read', offset, data: data.toString('base64'), eof: data.length < wanted }
  }

  async close(): Promise<void> {
    const file = await this.file.catch(() => null)
    if (file) await call(file.sftp, (done) => file.sftp.close(file.handle, done)).catch(() => {})
  }
}

async function openForReading(channel: Promise<any>, path: string) {
  const sftp = await channel
  // Look before opening: opening a pipe hangs the whole SFTP server, and a
  // device such as /dev/zero never ends.
  const stat = describe(await call(sftp, (done) => sftp.stat(path, done)))
  if (stat.kind !== 'file') throw notAFile(stat)
  return { sftp, handle: await openToRead(sftp, path), stat }
}

/** Reads until the server says there is no more, because files under /proc claim to be empty. */
async function readPiece(
  sftp: any,
  handle: Buffer,
  offset: number,
  length: number,
): Promise<Buffer> {
  const data = Buffer.allocUnsafe(length)
  let filled = 0
  while (filled < length) {
    const count = await call<number>(sftp, (done) =>
      sftp.read(handle, data, filled, length - filled, offset + filled, done),
    )
    if (!count) break
    filled += count
  }
  return data.subarray(0, filled)
}

function openToRead(sftp: any, path: string): Promise<Buffer> {
  return call<Buffer>(sftp, (done) => sftp.open(path, 'r', done))
}

/** Everything in an open file. Closes it at the end. */
async function* readPieces(sftp: any, handle: Buffer): AsyncGenerator<Buffer> {
  try {
    let offset = 0
    let piece: Buffer
    do {
      piece = await readPiece(sftp, handle, offset, MAX_READ_BYTES)
      yield piece
      offset += piece.length
    } while (piece.length === MAX_READ_BYTES)
  } finally {
    await call(sftp, (done) => sftp.close(handle, done)).catch(() => {})
  }
}

async function readAll(sftp: any, path: string): Promise<Buffer> {
  const pieces: Buffer[] = []
  for await (const piece of readPieces(sftp, await openToRead(sftp, path))) pieces.push(piece)
  return Buffer.concat(pieces)
}

/**
 * New contents for a file, kept apart from the original until `commit`.
 *
 * They go to a temporary file next to the original, which then gets the
 * original's owner and permissions and takes its place in one step. Where that
 * can't work (someone else's file, or one that is a mount point) they are
 * copied into the original instead. Without permission to create files in the
 * folder, they wait in memory until then.
 */
class WriteFile {
  private readonly target: Promise<WriteTarget>
  private readonly writes: Promise<void>[] = []
  private size = 0
  private finished = false

  constructor(
    channel: Promise<any>,
    path: string,
    ifExists: 'replace' | 'fail',
    expect: FileVersion | undefined,
  ) {
    this.target = prepareTarget(channel, path, ifExists, expect)
    this.target.catch(() => {}) // Reported by whichever request awaits it.
  }

  async opened(): Promise<SftpReply> {
    await this.target
    return { op: 'done' }
  }

  async write(data: Buffer): Promise<SftpReply> {
    // Claim the position now: the next piece may arrive before this one is written.
    const position = this.size
    this.size += data.length
    const write = this.target.then(async ({ sftp, temp, pieces }) => {
      if (temp) await writeAll(sftp, temp.handle, data, position)
      else pieces.push(data)
    })
    this.writes.push(write)
    await write
    return { op: 'done' }
  }

  async commit(): Promise<SftpReply> {
    this.finished = true
    const target = await this.target
    const { sftp, path } = target
    try {
      await Promise.all(this.writes)
      await putInPlace(target)
    } finally {
      await discardTemp(target)
    }
    return { op: 'commit', stat: describe(await call(sftp, (done) => sftp.stat(path, done))) }
  }

  async close(): Promise<void> {
    if (this.finished) return
    this.finished = true
    const target = await this.target.catch(() => null)
    await Promise.allSettled(this.writes)
    if (target) await discardTemp(target)
  }
}

interface WriteTarget {
  sftp: any
  /** Where the contents end up, with links followed. */
  path: string
  /** Stats of the file that was there at the start, if any. */
  original: any | null
  expect: FileVersion | undefined
  /** null once it has taken its place, or when it has to stay where it is. */
  temp: { path: string; handle: Buffer; closed: boolean } | null
  /** The contents, when there could be no `temp`. */
  pieces: Buffer[]
}

async function prepareTarget(
  channel: Promise<any>,
  requestedPath: string,
  ifExists: 'replace' | 'fail',
  expect: FileVersion | undefined,
): Promise<WriteTarget> {
  const sftp = await channel
  const path = await followLinks(sftp, requestedPath)
  const original = await statIfExists(sftp, path)
  if (original) {
    const stat = describe(original)
    if (stat.kind !== 'file') throw notAFile(stat)
    if (ifExists === 'fail') throw nameTaken()
  }
  if (expect) requireVersion(original, expect)

  const target: WriteTarget = { sftp, path, original, expect, temp: null, pieces: [] }
  const tempPath = siblingName(path, 'tmp')
  try {
    const handle = await call<Buffer>(sftp, (done) =>
      // Private until it has the original's permissions. A new file gets the usual ones.
      sftp.open(tempPath, 'wx', original ? 0o600 : 0o666, done),
    )
    target.temp = { path: tempPath, handle, closed: false }
  } catch (err) {
    if (!original) throw err
  }
  return target
}

/** Saving a link must change the file it points to, not turn the link into a file. */
async function followLinks(sftp: any, path: string): Promise<string> {
  for (let hops = 0; hops < 16; hops++) {
    const stat = await call<any>(sftp, (done) => sftp.lstat(path, done)).catch(ignoreMissing)
    if (!stat?.isSymbolicLink()) return path
    const link = await call<string>(sftp, (done) => sftp.readlink(path, done))
    path = link.startsWith('/') ? link : path.slice(0, path.lastIndexOf('/') + 1) + link
  }
  throw new SftpError('failed', 'Too many links')
}

/** Give `path` the owner, group and permissions of `original`. False if the server won't. */
async function copyAttributes(sftp: any, original: any, path: string): Promise<boolean> {
  const { uid, gid, mode } = original
  if (mode === undefined) return false // This server doesn't tell.
  const look = () => call<any>(sftp, (done) => sftp.stat(path, done))
  const sameOwner = (stat: any) => stat.uid === uid && stat.gid === gid
  // Only ask for what differs, because some servers refuse any change.
  try {
    let current = await look()
    if (!sameOwner(current)) {
      await call(sftp, (done) => sftp.chown(path, uid, gid, done))
      current = await look() // This can have cleared the setuid and setgid bits.
    }
    if (current.mode !== mode) {
      await call(sftp, (done) => sftp.chmod(path, mode & 0o7777, done))
      current = await look()
    }
    return sameOwner(current) && current.mode === mode
  } catch {
    return false
  }
}

async function putInPlace(target: WriteTarget): Promise<void> {
  const { sftp, path, temp } = target
  if (temp) {
    await call(sftp, (done) => sftp.close(temp.handle, done))
    temp.closed = true
  }
  if (temp && !target.original) {
    await renameToFreeName(sftp, temp.path, path)
    target.temp = null
    return
  }
  // Sending the contents may have taken a while, so look at the file again.
  const current = await statIfExists(sftp, path)
  if (target.expect) requireVersion(current, target.expect)
  const original = current ?? target.original
  // Only now, because writing to a file clears its setuid and setgid bits.
  if (temp && (await copyAttributes(sftp, original, temp.path)) && (await swap(target))) return
  await overwrite(target, original)
}

/** Lets `temp` take the place of the original. False if the server won't, and nothing changed. */
async function swap(target: WriteTarget): Promise<boolean> {
  const { sftp, path } = target
  const temp = target.temp!.path
  const rename = (from: string, to: string) =>
    call(sftp, (done) => sftp.rename(from, to, done)).then(
      () => true,
      () => false,
    )
  try {
    await call(sftp, (done) => sftp.ext_openssh_rename(temp, path, done))
    target.temp = null
    return true
  } catch (err: any) {
    const unsupported = err?.code === 8 || /does not support this extended/i.test(err?.message)
    if (!unsupported) return false
  }
  // Step the original aside rather than deleting it, so it can always be put back.
  const backup = siblingName(path, 'bak')
  if (!(await rename(path, backup))) return false
  if (await rename(temp, path)) {
    target.temp = null
    await call(sftp, (done) => sftp.unlink(backup, done)).catch(() => {})
    return true
  }
  if (await rename(backup, path)) return false
  target.temp = null
  throw new SftpError(
    'failed',
    `The server stopped halfway. The old version is now ${backup} and the new one ${temp}`,
  )
}

/** Refuses a name that is taken, also on servers where a rename would replace what is there. */
async function renameToFreeName(sftp: any, from: string, to: string): Promise<void> {
  const refuseIfTaken = async () => {
    const taken = await call<any>(sftp, (done) => sftp.lstat(to, done)).catch(ignoreMissing)
    if (taken) throw nameTaken()
  }
  await refuseIfTaken()
  try {
    await call(sftp, (done) => sftp.rename(from, to, done))
  } catch (err) {
    // The server doesn't say that this is why it failed.
    await refuseIfTaken()
    throw err
  }
}

/** Writes the new contents into the original. Puts the old ones back if that fails. */
async function overwrite(target: WriteTarget, original: any): Promise<void> {
  const { sftp, path, temp } = target
  let contents: Iterable<Buffer> | AsyncIterable<Buffer> = target.pieces
  if (temp) {
    // Readable for us again, whatever it was given for the swap. Open it before
    // the original, which is empty from the moment it is opened for writing.
    await call(sftp, (done) => sftp.chmod(temp.path, 0o600, done)).catch(() => {})
    contents = readPieces(sftp, await openToRead(sftp, temp.path))
  }
  const previous =
    original.size <= MAX_SAFETY_COPY_BYTES ? await readAll(sftp, path).catch(() => null) : null

  let touched = false
  const replaceWith = async (pieces: Iterable<Buffer> | AsyncIterable<Buffer>) => {
    const handle = await call<Buffer>(sftp, (done) => sftp.open(path, 'w', done))
    touched = true
    try {
      let position = 0
      for await (const piece of pieces) {
        await writeAll(sftp, handle, piece, position)
        position += piece.length
      }
    } finally {
      await call(sftp, (done) => sftp.close(handle, done)).catch(() => {})
    }
    return true
  }
  try {
    await replaceWith(contents)
  } catch (err) {
    if (!touched) throw err
    // Most likely a full disk. The old contents still fit.
    if (previous && (await replaceWith([previous]).catch(() => false))) throw err
    target.temp = null
    throw new SftpError(
      'failed',
      'The server stopped halfway, and the file is damaged. ' +
        (temp ? `The new version is in ${temp.path}` : 'Try again before you close this page'),
    )
  }

  const { mode } = await call<any>(sftp, (done) => sftp.stat(path, done))
  if (mode !== original.mode) {
    await call(sftp, (done) => sftp.chmod(path, original.mode & 0o7777, done)).catch(() => {})
  }
}

async function discardTemp({ sftp, temp }: WriteTarget): Promise<void> {
  if (!temp) return
  if (!temp.closed) await call(sftp, (done) => sftp.close(temp.handle, done)).catch(() => {})
  temp.closed = true
  await call(sftp, (done) => sftp.unlink(temp.path, done)).catch(() => {})
}

async function writeAll(sftp: any, handle: Buffer, data: Buffer, position: number): Promise<void> {
  if (data.length > 0) {
    await call(sftp, (done) => sftp.write(handle, data, 0, data.length, position, done))
  }
}

async function list(sftp: any, path: string) {
  const entries: any[] = []
  const handle = await call<Buffer>(sftp, (done) => sftp.opendir(path, done))
  try {
    for (;;) {
      // Batch by batch, so that a huge folder isn't mistaken for a dead server.
      entries.push(...(await call<any[]>(sftp, (done) => sftp.readdir(handle, done))))
    }
  } catch (err: any) {
    if (err?.code !== 1) throw err // 1: no more entries
  } finally {
    await call(sftp, (done) => sftp.close(handle, done)).catch(() => {})
  }
  return entries.map(({ filename, longname, attrs }) => ({
    name: filename,
    longname,
    size: attrs?.size,
    mode: attrs?.mode,
    mtime: attrs?.mtime,
  }))
}

function describe({ size = 0, mode = 0, mtime = 0 }: any): FileStat {
  const type = mode & 0o170000
  // Some servers leave the type out.
  const kind = type === 0o100000 || type === 0 ? 'file' : type === 0o040000 ? 'directory' : 'other'
  return { kind, size, mode, mtime }
}

function requireVersion(stat: any | null, { size, mtime }: FileVersion): void {
  const found = stat && describe(stat)
  if (found?.size !== size || found.mtime !== mtime) {
    throw new SftpError('changed', 'The file changed on the server')
  }
}

function notAFile({ kind }: FileStat): SftpError {
  const what = kind === 'directory' ? 'a folder' : 'a pipe, socket or device'
  return new SftpError('not-a-file', `This is ${what}, not a file`)
}

function nameTaken(): SftpError {
  return new SftpError('exists', 'Something with this name already exists')
}

function statIfExists(sftp: any, path: string): Promise<any | null> {
  return call<any>(sftp, (done) => sftp.stat(path, done)).catch(ignoreMissing)
}

function ignoreMissing(err: any): null {
  if (err?.code === 2) return null
  throw err
}

/** A hidden name in the same folder, short enough for any file system. */
function siblingName(path: string, extension: string): string {
  const id = crypto.randomUUID().slice(0, 8)
  return `${path.slice(0, path.lastIndexOf('/') + 1)}.tapssh-${id}.${extension}`
}
