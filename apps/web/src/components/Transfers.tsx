import { useEffect, useRef, useState } from 'react'
import type { FileStat, SftpEntry } from '@tapssh/shared'
import { numbered } from '../lib/entries'
import { formatBytes, formatMtime } from '../lib/format'
import { useDevice } from '../lib/layout'
import { basename, dirname, joinPath } from '../lib/path'
import { saveBlob } from '../lib/save-blob'
import { messageOf, SftpError, type SftpClient, type TransferOptions } from '../lib/sftp-client'
import { note } from '../store/questions'
import { Button } from './Button'
import type { Trouble } from './Files'
import { Sheet } from './Layer'

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
/** A phone has to hold the whole file before it can save it. */
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024
/** Showing every piece that arrives would keep a phone busy with that alone. */
const PROGRESS_INTERVAL_MS = 250

interface Transfer {
  /** As in "Uploading photo.jpg". */
  label: string
  /** Which one of how many. */
  position: { at: number; of: number }
  done: number
  total: number
  cancel: () => void
}

type NameAnswer = 'number' | 'replace' | 'skip' | 'cancel'

/** An upload that found its name taken. */
interface NameTaken {
  file: File
  /** null if it could not be looked up. */
  onServer: FileStat | null
  /** A name that is free. */
  freeName: string
  position: Transfer['position']
  answer: (answer: NameAnswer) => void
}

/** Uploads and downloads, one after another. */
export function useTransfers({
  client,
  names,
  onTrouble,
  onUploaded,
}: {
  client: SftpClient
  /** What the folder contains, to find a name that is free. */
  names: SftpEntry[] | undefined
  onTrouble: (trouble: Trouble | null) => void
  onUploaded: () => Promise<void>
}) {
  const [transfer, setTransfer] = useState<Transfer | null>(null)
  const [nameTaken, setNameTaken] = useState<NameTaken | null>(null)
  const latestNames = useRef(names)
  useEffect(() => {
    latestNames.current = names
  }, [names])

  /** Shows progress and a way to stop. */
  async function track(
    label: string,
    total: number,
    controller: AbortController,
    position: Transfer['position'],
    run: (options: TransferOptions) => Promise<void>,
  ): Promise<void> {
    const cancel = () => controller.abort()
    let shownAt = 0
    setTransfer({ label, position, done: 0, total, cancel })
    await run({
      signal: controller.signal,
      onProgress: (done, total) => {
        if (Date.now() - shownAt < PROGRESS_INTERVAL_MS) return
        shownAt = Date.now()
        setTransfer({ label, position, done, total, cancel })
      },
    })
  }

  async function download(path: string, size: number): Promise<void> {
    const name = basename(path)
    const controller = new AbortController()
    onTrouble(null)
    try {
      await track(`Downloading ${name}`, size, controller, { at: 1, of: 1 }, async (options) => {
        const { blob } = await client.readFile(path, { ...options, maxBytes: MAX_DOWNLOAD_BYTES })
        saveBlob(blob, name)
      })
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof SftpError && err.code === 'too-big') {
        const limit = formatBytes(MAX_DOWNLOAD_BYTES)
        onTrouble({
          message: `${name} is ${formatBytes(err.size)}. Downloads are limited to ${limit}.`,
        })
      } else {
        onTrouble({ message: messageOf(err), retry: () => void download(path, size) })
      }
    } finally {
      setTransfer(null)
    }
  }

  async function upload(files: File[], folder: string): Promise<void> {
    const controller = new AbortController()
    const tooBig = files.filter((file) => file.size > MAX_UPLOAD_BYTES)
    const waiting = files.filter((file) => file.size <= MAX_UPLOAD_BYTES)
    let uploaded = 0
    let failure: Trouble | null = null
    onTrouble(null)
    for (const [i, file] of waiting.entries()) {
      try {
        const position = { at: i + 1, of: waiting.length }
        if (await uploadOne(file, joinPath(folder, file.name), position, controller)) uploaded++
      } catch (err) {
        if (controller.signal.aborted) break
        const rest = waiting.slice(i)
        failure = { message: messageOf(err), retry: () => void upload(rest, folder) }
        break
      }
      if (controller.signal.aborted) break
    }
    setTransfer(null)
    if (uploaded > 0) {
      await onUploaded()
      note(uploaded === 1 ? '1 file uploaded' : `${uploaded} files uploaded`)
    }
    if (tooBig.length > 0 && !failure) {
      const which = new Intl.ListFormat('en').format(tooBig.map((file) => file.name))
      const limit = formatBytes(MAX_UPLOAD_BYTES)
      failure = { message: `${which}: uploads are limited to ${limit} for each file.` }
    }
    if (failure) onTrouble(failure)
  }

  /** Resolves to false if the file was skipped. */
  async function uploadOne(
    file: File,
    path: string,
    position: Transfer['position'],
    controller: AbortController,
  ): Promise<boolean> {
    const send = (to: string, ifExists: 'fail' | 'replace') =>
      track(`Uploading ${file.name}`, file.size, controller, position, async (options) => {
        const bytes = new Uint8Array(await file.arrayBuffer())
        await client.writeFile(to, bytes, { ...options, ifExists })
      })
    try {
      await send(path, 'fail')
      return true
    } catch (err) {
      if (!isTaken(err)) throw err
    }

    const taken = new Set(latestNames.current?.map(({ name }) => name))
    let n = 2
    while (taken.has(numbered(file.name, n))) n++
    const onServer = await client.stat(path).catch(() => null)
    if (controller.signal.aborted) return false
    const answer = await new Promise<NameAnswer>((answer) =>
      setNameTaken({ file, onServer, freeName: numbered(file.name, n), position, answer }),
    )
    setNameTaken(null)
    if (answer === 'cancel') controller.abort()
    if (answer === 'cancel' || answer === 'skip') return false
    if (answer === 'replace') {
      await send(path, 'replace')
      return true
    }
    for (; ; n++) {
      try {
        await send(joinPath(dirname(path), numbered(file.name, n)), 'fail')
        return true
      } catch (err) {
        if (!isTaken(err) || n > 99) throw err
      }
    }
  }

  return { transfer, nameTaken, upload, download }
}

function isTaken(err: unknown): boolean {
  return err instanceof SftpError && (err.code === 'exists' || err.code === 'not-a-file')
}

/** Which of the two files should stay? Or both? */
export function NameTakenSheet({ file, onServer, freeName, position, answer }: NameTaken) {
  const device = useDevice()
  const replaceable = onServer?.kind === 'file'
  return (
    <Sheet
      title={
        onServer?.kind === 'directory'
          ? `There is a folder called ${file.name}`
          : `${file.name} is already here`
      }
      sticky
      onClose={() => answer('cancel')}
    >
      {replaceable && (
        <div className="mb-3 flex gap-2.5">
          <Version label="On the server" size={onServer.size} mtime={onServer.mtime} />
          <Version
            label={device === 'phone' ? 'From your phone' : 'From your computer'}
            size={file.size}
            mtime={file.lastModified / 1000}
          />
        </div>
      )}
      <div className="space-y-2.5">
        <Button tone="yellow" className="w-full wrap-anywhere" onClick={() => answer('number')}>
          Keep both, as {freeName}
        </Button>
        <div className="flex gap-2.5">
          {replaceable && (
            <Button className="flex-1 text-rust" onClick={() => answer('replace')}>
              Replace
            </Button>
          )}
          <Button className="flex-1" onClick={() => answer('skip')}>
            Skip
          </Button>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between">
        <span>{position.of > 1 && `File ${position.at} of ${position.of}`}</span>
        <button
          type="button"
          className="plain px-1 font-extrabold underline"
          onClick={() => answer('cancel')}
        >
          Cancel upload
        </button>
      </div>
      {position.of > 1 && <Bar done={position.at - 1} total={position.of} />}
    </Sheet>
  )
}

function Version({ label, size, mtime }: { label: string; size: number; mtime: number }) {
  return (
    <div className="well min-w-0 flex-1 px-4 pt-2.5 pb-3 leading-snug">
      <p className="text-[15px] text-brown">{label}</p>
      <p className="font-fun text-xl font-normal">{formatBytes(size)}</p>
      <p className="text-[15px] text-brown">{formatMtime(mtime)}</p>
    </div>
  )
}

/** Below the list, as long as something is on its way. */
export function TransferStrip({ transfer }: { transfer: Transfer | null }) {
  if (!transfer) return null
  const { label, position, done, total, cancel } = transfer
  return (
    <div className="shrink-0 border-t-2 border-sand bg-butter px-4 pt-1.5 pb-3 text-[15px]">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 truncate">
          {label}
          {position.of > 1 && ` (${position.at} of ${position.of})`}
        </p>
        <span className="shrink-0 text-brown">{describeProgress(done, total)}</span>
        <button type="button" className="plain px-1 font-extrabold underline" onClick={cancel}>
          Cancel
        </button>
      </div>
      <Bar done={done} total={Math.max(done, total)} />
    </div>
  )
}

function Bar({ done, total }: { done: number; total: number }) {
  return (
    <div className="h-2.5 overflow-hidden rounded-full bg-sand/50">
      <div
        className="h-full rounded-full bg-[#4caf5d]"
        style={{ width: `${total > 0 ? (100 * done) / total : 0}%` }}
      />
    </div>
  )
}

function describeProgress(done: number, total: number): string {
  // Files under /proc and growing logs don't say how big they will turn out.
  if (done === 0 || total < done) return formatBytes(done)
  return `${Math.floor((done / total) * 100)}% of ${formatBytes(total)}`
}
