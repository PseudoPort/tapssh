import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { SftpEntry } from '@tapssh/shared'
import { FileEditor } from '../components/FileEditor'
import {
  basename,
  breadcrumbs,
  dirname,
  formatBytes,
  formatMtime,
  isDirLongname,
  isDirMode,
  isSymlinkLongname,
  isSymlinkMode,
  joinPath,
} from '../lib/path'
import { saveBlob } from '../lib/save-blob'
import { SftpClient, SftpError, type TransferOptions } from '../lib/sftp-client'
import { onWake } from '../lib/wake'
import { useDraftsStore } from '../store/drafts'
import { useSessionStore } from '../store/session'

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
/** A phone has to hold the whole file before it can save it. */
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024
/** Showing every piece that arrives would keep a phone busy with that alone. */
const PROGRESS_INTERVAL_MS = 250

interface Problem {
  message: string
  retry?: () => void
}

interface Transfer {
  label: string
  done: number
  total: number
  cancel: () => void
}

/** An upload that found its name taken. */
interface NameTaken {
  file: File
  path: string
  /** By a folder or something else that can't be replaced with a file. */
  byFolder: boolean
}

export function FilesScreen({ sessionId, target }: { sessionId: string; target: string }) {
  const ended = useSessionStore((s) => s.status === 'closed')
  const client = useMemo(() => new SftpClient(sessionId), [sessionId])

  const [cwd, setCwd] = useState('/')
  const [entries, setEntries] = useState<SftpEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [transfer, setTransfer] = useState<Transfer | null>(null)
  const [openPath, setOpenPath] = useState<string | null>(null)
  const [actionMenu, setActionMenu] = useState<SftpEntry | null>(null)
  const [nameTaken, setNameTaken] = useState<NameTaken | null>(null)
  // Only the paths: their text changes with every key that is typed in the editor.
  const unsaved = useDraftsStore(
    useShallow((s) =>
      s.drafts.filter((d) => d.target === target && d.path !== openPath).map((d) => d.path),
    ),
  )

  useEffect(() => {
    client.open()
    const stopWaking = onWake(() => client.wake())
    return () => {
      stopWaking()
      client.close()
    }
  }, [client])

  /** Counts folder loads, so that a slow answer can't replace a newer one. */
  const lastLoad = useRef(0)
  const cwdRef = useRef('/')

  const loadPath = useCallback(
    async (path: string) => {
      const load = ++lastLoad.current
      setLoading(true)
      setProblem(null)
      try {
        const found = await client.list(path)
        if (load !== lastLoad.current) return
        cwdRef.current = path
        setCwd(path)
        setEntries(sortEntries(found))
      } catch (err) {
        if (load !== lastLoad.current) return
        setProblem({ message: messageOf(err), retry: () => void loadPath(path) })
      }
      setLoading(false)
    },
    [client],
  )
  const refresh = useCallback(() => loadPath(cwdRef.current), [loadPath])

  useEffect(() => void loadPath('/'), [loadPath])

  const openEntry = useCallback(
    async (entry: SftpEntry) => {
      const path = joinPath(cwd, entry.name)
      if (isDirectory(entry)) return loadPath(path)
      if (isLink(entry)) {
        // Whether to browse or to open it depends on what the link points to.
        setBusy(`open:${entry.name}`)
        setProblem(null)
        try {
          const { kind } = await client.stat(path)
          if (kind === 'directory') return await loadPath(path)
        } catch (err) {
          const broken = err instanceof SftpError && err.code === 'not-found'
          return setProblem(
            broken
              ? { message: `${entry.name} is a link to something that doesn't exist.` }
              : { message: messageOf(err), retry: () => void openEntry(entry) },
          )
        } finally {
          setBusy(null)
        }
      }
      setOpenPath(path)
    },
    [client, cwd, loadPath],
  )

  /** Runs something that changes the folder, and shows the folder as it is after that. */
  async function change(name: string, action: () => Promise<void>) {
    setBusy(name)
    try {
      await action()
      await refresh()
    } catch (err) {
      setProblem({ message: messageOf(err) })
    } finally {
      setBusy(null)
    }
  }

  function makeFolder() {
    const name = window.prompt('New folder name:')?.trim()
    if (name) void change('mkdir', () => client.mkdir(joinPath(cwd, name)))
  }

  function rename(entry: SftpEntry) {
    const name = window.prompt(`Rename "${entry.name}" to:`, entry.name)?.trim()
    if (!name || name === entry.name) return
    void change(`rename:${entry.name}`, () =>
      client.rename(joinPath(cwd, entry.name), joinPath(cwd, name)),
    )
  }

  function remove(entry: SftpEntry) {
    const directory = isDirectory(entry)
    const verb = directory ? 'Delete folder (must be empty)' : 'Delete file'
    if (!window.confirm(`${verb} "${entry.name}"?`)) return
    const path = joinPath(cwd, entry.name)
    void change(`delete:${entry.name}`, () =>
      directory ? client.rmdir(path) : client.unlink(path),
    )
  }

  /** Shows progress and a way to stop. Resolves to false when it was stopped. */
  async function track(
    label: string,
    total: number,
    run: (options: TransferOptions) => Promise<void>,
  ): Promise<boolean> {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    let shownAt = 0
    setProblem(null)
    setTransfer({ label, done: 0, total, cancel })
    try {
      await run({
        signal: controller.signal,
        onProgress: (done, total) => {
          if (Date.now() - shownAt < PROGRESS_INTERVAL_MS) return
          shownAt = Date.now()
          setTransfer({ label, done, total, cancel })
        },
      })
      return true
    } catch (err) {
      if (controller.signal.aborted) return false
      throw err
    } finally {
      setTransfer(null)
    }
  }

  async function download(entry: SftpEntry) {
    try {
      await track(`Downloading ${entry.name}`, entry.size ?? 0, async (options) => {
        const { blob } = await client.readFile(joinPath(cwd, entry.name), {
          ...options,
          maxBytes: MAX_DOWNLOAD_BYTES,
        })
        saveBlob(blob, entry.name)
      })
    } catch (err) {
      if (err instanceof SftpError && err.code === 'too-big') {
        const limit = formatBytes(MAX_DOWNLOAD_BYTES)
        setProblem({
          message: `${entry.name} is ${formatBytes(err.size)}. Downloads are limited to ${limit}.`,
        })
      } else {
        setProblem({ message: messageOf(err), retry: () => void download(entry) })
      }
    }
  }

  async function upload(file: File, path: string, ifTaken: 'ask' | 'replace' | 'number') {
    if (file.size > MAX_UPLOAD_BYTES) {
      return setProblem({ message: `Uploads are limited to ${formatBytes(MAX_UPLOAD_BYTES)}.` })
    }
    const ifExists = ifTaken === 'replace' ? 'replace' : 'fail'
    try {
      const finished = await track(`Uploading ${file.name}`, file.size, async (options) => {
        const bytes = new Uint8Array(await file.arrayBuffer())
        for (let n = 1; ; n++) {
          const name = ifTaken === 'number' ? numbered(path, n) : path
          try {
            await client.writeFile(name, bytes, { ...options, ifExists })
            return
          } catch (err) {
            if (ifTaken !== 'number' || !isTaken(err) || n === 99) throw err
          }
        }
      })
      if (finished) await refresh()
    } catch (err) {
      if (isTaken(err)) {
        setNameTaken({ file, path, byFolder: err.code === 'not-a-file' })
      } else {
        setProblem({ message: messageOf(err), retry: () => void upload(file, path, ifTaken) })
      }
    }
  }

  const crumbs = useMemo(() => breadcrumbs(cwd), [cwd])

  return (
    <div className="relative flex h-full flex-col">
      {!ended && (
        <Toolbar
          crumbs={crumbs}
          onCrumb={(p) => void loadPath(p)}
          onUp={() => void loadPath(dirname(cwd))}
          onRefresh={() => void refresh()}
          onMkdir={makeFolder}
          onUpload={(file) => void upload(file, joinPath(cwd, file.name), 'ask')}
          making={busy === 'mkdir'}
          uploading={transfer !== null}
          cwd={cwd}
        />
      )}
      {problem && !ended && (
        <div className="mx-3 mt-2 flex items-start justify-between gap-3 rounded-md border border-rose-700 bg-rose-950/40 p-2 text-sm text-rose-200">
          <span className="min-w-0 break-words">{problem.message}</span>
          <span className="flex shrink-0 gap-3 text-xs">
            {problem.retry && (
              <button className="underline" onClick={problem.retry}>
                try again
              </button>
            )}
            <button className="underline" onClick={() => setProblem(null)}>
              dismiss
            </button>
          </span>
        </div>
      )}
      {unsaved.length > 0 && (
        <div className="mx-3 mt-2 rounded-md border border-amber-700/60 bg-amber-950/40 p-2 text-sm text-amber-100">
          <p className="mb-1 text-xs">Not saved yet:</p>
          {unsaved.map((path) => (
            <button
              key={path}
              type="button"
              className="block w-full truncate py-1 text-left underline"
              onClick={() => setOpenPath(path)}
            >
              {path}
            </button>
          ))}
        </div>
      )}
      {ended ? (
        <p className="p-8 text-center text-[var(--tap-text-mute)]">
          Session is closed. Start a new connection from the Connect tab.
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading && (
            <p className="px-4 py-3 text-sm text-[var(--tap-text-mute)]">Loading…</p>
          )}
          {!loading && !problem && entries.length === 0 && (
            <p className="px-4 py-3 text-sm text-[var(--tap-text-mute)]">Empty directory.</p>
          )}
          <EntryList entries={entries} busy={busy} onOpen={openEntry} onActions={setActionMenu} />
        </div>
      )}
      {transfer && !ended && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--tap-border)] bg-[var(--tap-bg-elev)] px-3 py-2 text-xs">
          <span className="min-w-0 truncate">{transfer.label}</span>
          <span className="flex shrink-0 items-center gap-3">
            <span className="text-[var(--tap-text-mute)]">{describeProgress(transfer)}</span>
            <button type="button" className="underline" onClick={transfer.cancel}>
              cancel
            </button>
          </span>
        </div>
      )}
      {actionMenu && !ended && (
        <Sheet title={actionMenu.name} onClose={() => setActionMenu(null)}>
          {!isDirectory(actionMenu) && (
            <SheetButton
              disabled={transfer !== null}
              onClick={() => {
                setActionMenu(null)
                void download(actionMenu)
              }}
            >
              ⬇ Download
            </SheetButton>
          )}
          <SheetButton
            onClick={() => {
              setActionMenu(null)
              rename(actionMenu)
            }}
          >
            ✎ Rename
          </SheetButton>
          <SheetButton
            danger
            onClick={() => {
              setActionMenu(null)
              remove(actionMenu)
            }}
          >
            🗑 Delete
          </SheetButton>
        </Sheet>
      )}
      {nameTaken && !ended && (
        <Sheet
          title={
            nameTaken.byFolder
              ? `There is already a folder named ${basename(nameTaken.path)}`
              : `${basename(nameTaken.path)} already exists`
          }
          onClose={() => setNameTaken(null)}
        >
          <SheetButton
            onClick={() => {
              setNameTaken(null)
              void upload(nameTaken.file, nameTaken.path, 'number')
            }}
          >
            Keep both
          </SheetButton>
          {!nameTaken.byFolder && (
            <SheetButton
              danger
              onClick={() => {
                setNameTaken(null)
                void upload(nameTaken.file, nameTaken.path, 'replace')
              }}
            >
              Replace the file on the server
            </SheetButton>
          )}
        </Sheet>
      )}
      {openPath && (
        <FileEditor
          key={openPath}
          client={client}
          target={target}
          path={openPath}
          ended={ended}
          onClose={() => setOpenPath(null)}
          onSaved={() => void refresh()}
        />
      )}
    </div>
  )
}

function isDirectory(e: SftpEntry): boolean {
  return isDirMode(e.mode) || isDirLongname(e.longname)
}

function isLink(e: SftpEntry): boolean {
  return isSymlinkMode(e.mode) || isSymlinkLongname(e.longname)
}

function isTaken(err: unknown): err is SftpError {
  return err instanceof SftpError && (err.code === 'exists' || err.code === 'not-a-file')
}

/** '/a/photo.jpg', 2 → '/a/photo (2).jpg' */
function numbered(path: string, n: number): string {
  const name = basename(path)
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return joinPath(dirname(path), `${stem} (${n})${name.slice(stem.length)}`)
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function describeProgress({ done, total }: Transfer): string {
  // Files under /proc and growing logs don't say how big they will turn out.
  if (done === 0 || total < done) return formatBytes(done)
  return `${Math.floor((done / total) * 100)}% of ${formatBytes(total)}`
}

function sortEntries(arr: SftpEntry[]): SftpEntry[] {
  return [...arr].sort((a, b) => {
    const aDir = isDirectory(a)
    const bDir = isDirectory(b)
    if (aDir !== bDir) return aDir ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

/** Apart from the rest, because a folder can have thousands of entries. */
const EntryList = memo(function EntryList({
  entries,
  busy,
  onOpen,
  onActions,
}: {
  entries: SftpEntry[]
  busy: string | null
  onOpen: (entry: SftpEntry) => Promise<void>
  onActions: (entry: SftpEntry) => void
}) {
  return (
    <ul className="divide-y divide-[var(--tap-border)]">
      {entries.map((e) => {
        const dir = isDirectory(e)
        const working = busy?.endsWith(`:${e.name}`)
        return (
          <li key={e.name} className="flex items-center gap-2 px-3 py-2">
            <button
              className="flex min-w-0 flex-1 items-center gap-2 text-left active:bg-slate-800/40"
              onClick={() => void onOpen(e)}
            >
              <span className="text-base">{dir ? '📁' : isLink(e) ? '🔗' : '📄'}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">
                  {e.name}
                </span>
                <span className="block truncate text-[11px] text-[var(--tap-text-mute)]">
                  {dir
                    ? 'directory'
                    : `${formatBytes(e.size)}${e.mtime ? ` · ${formatMtime(e.mtime)}` : ''}`}
                </span>
              </span>
            </button>
            <button
              type="button"
              aria-label={`Actions for ${e.name}`}
              className="shrink-0 rounded-md border border-[var(--tap-border)] px-2 py-1 text-xs text-[var(--tap-text-mute)] active:bg-slate-800/40"
              onClick={() => onActions(e)}
              disabled={working}
            >
              {working ? '…' : '⋯'}
            </button>
          </li>
        )
      })}
    </ul>
  )
})

function Toolbar({
  crumbs,
  onCrumb,
  onUp,
  onRefresh,
  onMkdir,
  onUpload,
  making,
  uploading,
  cwd,
}: {
  crumbs: Array<{ name: string; path: string }>
  onCrumb: (path: string) => void
  onUp: () => void
  onRefresh: () => void
  onMkdir: () => void
  onUpload: (file: File) => void
  making: boolean
  uploading: boolean
  cwd: string
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  return (
    <div className="shrink-0 border-b border-[var(--tap-border)] bg-[var(--tap-bg-elev)]">
      <div className="flex items-center gap-2 overflow-x-auto px-3 py-2 text-xs">
        {crumbs.map((c, i) => (
          <span key={c.path} className="flex items-center gap-1">
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-[var(--tap-text-mute)] hover:text-[var(--tap-text)]"
              onClick={() => onCrumb(c.path)}
            >
              {c.name}
            </button>
            {i < crumbs.length - 1 && <span className="text-[var(--tap-text-mute)]">/</span>}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--tap-border)] px-2 py-1.5">
        <button
          type="button"
          aria-label="Up one level"
          disabled={cwd === '/'}
          className="rounded-md border border-[var(--tap-border)] bg-[var(--tap-bg)] px-2 py-1 text-xs disabled:opacity-40"
          onClick={onUp}
        >
          ⬆ Up
        </button>
        <button
          type="button"
          className="rounded-md border border-[var(--tap-border)] bg-[var(--tap-bg)] px-2 py-1 text-xs"
          onClick={onRefresh}
        >
          ⟳ Refresh
        </button>
        <button
          type="button"
          className="rounded-md border border-[var(--tap-border)] bg-[var(--tap-bg)] px-2 py-1 text-xs"
          onClick={onMkdir}
          disabled={making}
        >
          {making ? '…' : '＋ Folder'}
        </button>
        <button
          type="button"
          className="rounded-md border border-sky-700 bg-sky-900/30 px-2 py-1 text-xs text-sky-100 disabled:opacity-40"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
        >
          ⬆ Upload
        </button>
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) onUpload(f)
            e.target.value = ''
          }}
        />
      </div>
    </div>
  )
}

function Sheet({
  title,
  onClose,
  children,
}: {
  title: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <div
      className="absolute inset-0 z-30 flex items-end bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-full rounded-t-xl border-t border-[var(--tap-border)] bg-[var(--tap-bg-elev)] p-3"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-2 truncate px-1 text-sm font-medium">{title}</p>
        <div className="grid gap-2">
          {children}
          <button
            type="button"
            className="rounded-md py-2 text-sm text-[var(--tap-text-mute)]"
            onClick={onClose}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

function SheetButton({
  danger = false,
  disabled = false,
  onClick,
  children,
}: {
  danger?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className={`rounded-md border py-2 text-sm disabled:opacity-40 ${
        danger
          ? 'border-rose-700/60 bg-rose-950/30 text-rose-200'
          : 'border-[var(--tap-border)] bg-[var(--tap-bg)]'
      }`}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
