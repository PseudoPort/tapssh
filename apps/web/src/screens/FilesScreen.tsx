import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SftpEntry } from '@tapssh/shared'
import { useSessionStore } from '../store/session'
import { SftpClient } from '../lib/sftp-client'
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

const LazyEditor = lazy(() =>
  import('../components/Editor').then((m) => ({ default: m.Editor })),
)

const MAX_PREVIEW_BYTES = 256 * 1024 // 256 KB
const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'log', 'csv', 'tsv',
  'json', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env',
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'json5',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat',
  'html', 'htm', 'css', 'scss', 'sass', 'less',
  'xml', 'svg', 'sql', 'lua', 'php', 'pl', 'r', 'jl', 'dockerfile',
])

function looksLikeText(name: string): boolean {
  const ext = name.toLowerCase().split('.').pop()
  if (!ext) return false
  if (TEXT_EXT.has(ext)) return true
  if (name.toLowerCase() === 'dockerfile' || name.toLowerCase() === 'makefile') return true
  return false
}

interface ViewState {
  cwd: string
  entries: SftpEntry[]
  loading: boolean
  error: string | null
}

export function FilesScreen() {
  const sessionId = useSessionStore((s) => s.sessionId)
  const status = useSessionStore((s) => s.status)
  const lastCwd = useSessionStore((s) => s.lastCwd)
  const setLastCwd = useSessionStore((s) => s.setLastCwd)
  const clientRef = useRef<SftpClient | null>(null)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [view, setView] = useState<ViewState>({
    cwd: lastCwd ?? '/',
    entries: [],
    loading: false,
    error: null,
  })
  const [busy, setBusy] = useState<string | null>(null)
  const [openFile, setOpenFile] = useState<{ path: string; name: string } | null>(null)
  const [actionMenu, setActionMenu] = useState<SftpEntry | null>(null)

  // Connect SFTP WS once we have a sessionId.
  useEffect(() => {
    if (!sessionId) return
    const client = new SftpClient(sessionId)
    clientRef.current = client
    let cancelled = false
    client.connect()
      .then(() => {
        if (cancelled) { client.close(); return }
        // Resume from the last directory the user was browsing in this
        // session. Falls back to `/` on first open or if the saved path is
        // gone (deleted, permissions changed, etc.).
        void loadInitialPath(client, lastCwd)
      })
      .catch((err) => {
        if (!cancelled) setConnectError(err?.message ?? String(err))
      })
    return () => {
      cancelled = true
      client.close()
      clientRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  const loadInitialPath = useCallback(async (client: SftpClient, preferred: string | null) => {
    setView((v) => ({ ...v, loading: true, error: null }))
    const target = preferred && preferred.startsWith('/') ? preferred : '/'
    try {
      const r = await client.list(target)
      setView({ cwd: r.path, entries: sortEntries(r.entries), loading: false, error: null })
      setLastCwd(r.path)
    } catch (err: any) {
      // Saved path is gone (deleted/permissions). Fall back to root.
      if (target !== '/') {
        try {
          const r = await client.list('/')
          setView({ cwd: '/', entries: sortEntries(r.entries), loading: false, error: null })
          setLastCwd('/')
          return
        } catch (err2: any) {
          setView((v) => ({ ...v, loading: false, error: err2?.message ?? String(err2) }))
          return
        }
      }
      setView((v) => ({ ...v, loading: false, error: err?.message ?? String(err) }))
    }
  }, [setLastCwd])

  const loadPath = useCallback(async (path: string) => {
    const client = clientRef.current
    if (!client) return
    setView((v) => ({ ...v, loading: true, error: null }))
    try {
      const r = await client.list(path)
      setView({ cwd: r.path, entries: sortEntries(r.entries), loading: false, error: null })
      setLastCwd(r.path)
    } catch (err: any) {
      setView((v) => ({ ...v, loading: false, error: err?.message ?? String(err) }))
    }
  }, [setLastCwd])

  const refresh = useCallback(() => loadPath(view.cwd), [loadPath, view.cwd])

  const onEntryClick = (entry: SftpEntry) => {
    const dir = isDirMode(entry.mode) || isDirLongname(entry.longname)
    const sym = isSymlinkMode(entry.mode) || isSymlinkLongname(entry.longname)
    const fullPath = joinPath(view.cwd, entry.name)
    if (dir) {
      void loadPath(fullPath)
    } else if (sym) {
      // Symlinks: try as directory first, fall back to file open.
      void loadPath(fullPath).catch(() => setOpenFile({ path: fullPath, name: entry.name }))
    } else {
      setOpenFile({ path: fullPath, name: entry.name })
    }
  }

  const onMkdir = async () => {
    const name = window.prompt('New folder name:')?.trim()
    if (!name) return
    const client = clientRef.current
    if (!client) return
    setBusy('mkdir')
    try {
      await client.mkdir(joinPath(view.cwd, name))
      await loadPath(view.cwd)
    } catch (err: any) {
      setView((v) => ({ ...v, error: err?.message ?? String(err) }))
    } finally {
      setBusy(null)
    }
  }

  const onUpload = async (file: File) => {
    const client = clientRef.current
    if (!client) return
    if (file.size > 8 * 1024 * 1024) {
      setView((v) => ({ ...v, error: 'Upload limit 8 MB in MVP.' }))
      return
    }
    setBusy('upload')
    try {
      const buf = await file.arrayBuffer()
      const b64 = arrayBufferToBase64(buf)
      await client.write(joinPath(view.cwd, file.name), b64, 'base64')
      await loadPath(view.cwd)
    } catch (err: any) {
      setView((v) => ({ ...v, error: err?.message ?? String(err) }))
    } finally {
      setBusy(null)
    }
  }

  const onAction = async (entry: SftpEntry, action: 'rename' | 'delete' | 'download') => {
    const client = clientRef.current
    if (!client) return
    const fullPath = joinPath(view.cwd, entry.name)
    setActionMenu(null)
    if (action === 'rename') {
      const newName = window.prompt(`Rename "${entry.name}" to:`, entry.name)?.trim()
      if (!newName || newName === entry.name) return
      setBusy(`rename:${entry.name}`)
      try {
        await client.rename(fullPath, joinPath(view.cwd, newName))
        await loadPath(view.cwd)
      } catch (err: any) {
        setView((v) => ({ ...v, error: err?.message ?? String(err) }))
      } finally {
        setBusy(null)
      }
    } else if (action === 'delete') {
      const isDir = isDirMode(entry.mode) || isDirLongname(entry.longname)
      const verb = isDir ? 'Delete folder (must be empty)' : 'Delete file'
      if (!window.confirm(`${verb} "${entry.name}"?`)) return
      setBusy(`delete:${entry.name}`)
      try {
        if (isDir) await client.rmdir(fullPath)
        else await client.unlink(fullPath)
        await loadPath(view.cwd)
      } catch (err: any) {
        setView((v) => ({ ...v, error: err?.message ?? String(err) }))
      } finally {
        setBusy(null)
      }
    } else if (action === 'download') {
      setBusy(`download:${entry.name}`)
      try {
        const r = await client.read(fullPath, 'base64')
        downloadBase64(r.content, entry.name)
      } catch (err: any) {
        setView((v) => ({ ...v, error: err?.message ?? String(err) }))
      } finally {
        setBusy(null)
      }
    }
  }

  const crumbs = useMemo(() => breadcrumbs(view.cwd), [view.cwd])

  if (!sessionId) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-[var(--tap-text-mute)]">
        Open a connection first.
      </div>
    )
  }

  if (status === 'closed') {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-[var(--tap-text-mute)]">
        Session is closed. Start a new connection from the Connect tab.
      </div>
    )
  }

  if (connectError) {
    return (
      <div className="m-3 rounded-md border border-rose-700 bg-rose-950/40 p-3 text-sm text-rose-200">
        SFTP connection failed: {connectError}
      </div>
    )
  }

  return (
    <div className="relative flex h-full flex-col">
      <Toolbar
        crumbs={crumbs}
        onCrumb={(p) => loadPath(p)}
        onUp={() => loadPath(dirname(view.cwd))}
        onRefresh={() => void refresh()}
        onMkdir={() => void onMkdir()}
        onUpload={(f) => void onUpload(f)}
        busy={busy}
        cwd={view.cwd}
      />
      {view.error && (
        <div className="mx-3 mt-2 flex items-start justify-between rounded-md border border-rose-700 bg-rose-950/40 p-2 text-sm text-rose-200">
          <span className="break-words">{view.error}</span>
          <button
            className="ml-2 shrink-0 text-xs underline"
            onClick={() => setView((v) => ({ ...v, error: null }))}
          >
            dismiss
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {view.loading && (
          <p className="px-4 py-3 text-sm text-[var(--tap-text-mute)]">Loading…</p>
        )}
        {!view.loading && view.entries.length === 0 && (
          <p className="px-4 py-3 text-sm text-[var(--tap-text-mute)]">Empty directory.</p>
        )}
        <ul className="divide-y divide-[var(--tap-border)]">
          {view.entries.map((e) => {
            const dir = isDirMode(e.mode) || isDirLongname(e.longname)
            const sym = isSymlinkMode(e.mode) || isSymlinkLongname(e.longname)
            const action = busy?.includes(`:${e.name}`)
            return (
              <li key={e.name} className="flex items-center gap-2 px-3 py-2">
                <button
                  className="flex flex-1 items-center gap-2 text-left active:bg-slate-800/40"
                  onClick={() => onEntryClick(e)}
                >
                  <span className="text-base">
                    {dir ? '📁' : sym ? '🔗' : '📄'}
                  </span>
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
                  onClick={() => setActionMenu(e)}
                  disabled={!!action}
                >
                  {action ? '…' : '⋯'}
                </button>
              </li>
            )
          })}
        </ul>
      </div>
      {actionMenu && (
        <ActionSheet
          entry={actionMenu}
          onClose={() => setActionMenu(null)}
          onAction={(a) => void onAction(actionMenu, a)}
        />
      )}
      {openFile && clientRef.current && (
        <FilePreview
          client={clientRef.current}
          path={openFile.path}
          name={openFile.name}
          onClose={() => setOpenFile(null)}
          onSaved={() => void refresh()}
        />
      )}
    </div>
  )
}

function sortEntries(arr: SftpEntry[]): SftpEntry[] {
  return [...arr].sort((a, b) => {
    const aDir = isDirMode(a.mode) || isDirLongname(a.longname)
    const bDir = isDirMode(b.mode) || isDirLongname(b.longname)
    if (aDir !== bDir) return aDir ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

function Toolbar({
  crumbs,
  onCrumb,
  onUp,
  onRefresh,
  onMkdir,
  onUpload,
  busy,
  cwd,
}: {
  crumbs: Array<{ name: string; path: string }>
  onCrumb: (path: string) => void
  onUp: () => void
  onRefresh: () => void
  onMkdir: () => void
  onUpload: (file: File) => void
  busy: string | null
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
          disabled={busy === 'mkdir'}
        >
          {busy === 'mkdir' ? '…' : '＋ Folder'}
        </button>
        <button
          type="button"
          className="rounded-md border border-sky-700 bg-sky-900/30 px-2 py-1 text-xs text-sky-100"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy === 'upload'}
        >
          {busy === 'upload' ? 'Uploading…' : '⬆ Upload'}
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

function ActionSheet({
  entry,
  onClose,
  onAction,
}: {
  entry: SftpEntry
  onClose: () => void
  onAction: (action: 'rename' | 'delete' | 'download') => void
}) {
  const isDir = isDirMode(entry.mode) || isDirLongname(entry.longname)
  return (
    <div
      className="absolute inset-0 z-30 flex items-end bg-black/40"
      onClick={onClose}
    >
      <div
        className="w-full rounded-t-xl border-t border-[var(--tap-border)] bg-[var(--tap-bg-elev)] p-3"
        onClick={(e) => e.stopPropagation()}
      >
        <p className="mb-2 truncate px-1 text-sm font-medium">{entry.name}</p>
        <div className="grid gap-2">
          {!isDir && (
            <button
              type="button"
              className="rounded-md border border-[var(--tap-border)] bg-[var(--tap-bg)] py-2 text-sm"
              onClick={() => onAction('download')}
            >
              ⬇ Download
            </button>
          )}
          <button
            type="button"
            className="rounded-md border border-[var(--tap-border)] bg-[var(--tap-bg)] py-2 text-sm"
            onClick={() => onAction('rename')}
          >
            ✎ Rename
          </button>
          <button
            type="button"
            className="rounded-md border border-rose-700/60 bg-rose-950/30 py-2 text-sm text-rose-200"
            onClick={() => onAction('delete')}
          >
            🗑 Delete
          </button>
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

function FilePreview({
  client,
  path,
  name,
  onClose,
  onSaved,
}: {
  client: SftpClient
  path: string
  name: string
  onClose: () => void
  onSaved: () => void
}) {
  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'too-big'; size: number }
    | { kind: 'binary'; size: number }
    | { kind: 'text'; original: string; current: string; bytes: number }
    | { kind: 'error'; message: string }
  >({ kind: 'loading' })
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        // Read base64 first so we can size-check before bothering with utf8 decode.
        const r = await client.read(path, 'base64')
        if (cancelled) return
        if (r.bytes > MAX_PREVIEW_BYTES) {
          setState({ kind: 'too-big', size: r.bytes })
          return
        }
        // Decode and check for binary content.
        const bytes = base64ToUint8Array(r.content)
        if (looksLikeText(name) && !hasNullByte(bytes)) {
          const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
          setState({ kind: 'text', original: text, current: text, bytes: r.bytes })
        } else if (!hasNullByte(bytes)) {
          // Unknown extension but appears to be text — preview read-only.
          const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
          setState({ kind: 'text', original: text, current: text, bytes: r.bytes })
        } else {
          setState({ kind: 'binary', size: r.bytes })
        }
      } catch (err: any) {
        if (!cancelled) setState({ kind: 'error', message: err?.message ?? String(err) })
      }
    })()
    return () => { cancelled = true }
  }, [client, path, name])

  const dirty = state.kind === 'text' && state.current !== state.original

  const onSave = async () => {
    if (state.kind !== 'text') return
    setSaving(true)
    setSaveError(null)
    try {
      await client.writeAtomic(path, state.current, 'utf8')
      setState({ ...state, original: state.current })
      onSaved()
    } catch (err: any) {
      setSaveError(err?.message ?? String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="absolute inset-0 z-40 flex flex-col bg-[var(--tap-bg)]">
      <header className="flex items-center justify-between border-b border-[var(--tap-border)] bg-[var(--tap-bg-elev)] px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{name}</p>
          <p className="truncate text-[11px] text-[var(--tap-text-mute)]">{path}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {state.kind === 'text' && (
            <button
              type="button"
              className="rounded-md border border-sky-700 bg-sky-900/40 px-3 py-1 text-xs text-sky-100 disabled:opacity-50"
              disabled={!dirty || saving}
              onClick={() => void onSave()}
            >
              {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
            </button>
          )}
          <button
            type="button"
            className="rounded-md border border-[var(--tap-border)] px-3 py-1 text-xs"
            onClick={() => {
              if (dirty && !confirm('Discard unsaved changes?')) return
              onClose()
            }}
          >
            Close
          </button>
        </div>
      </header>
      {saveError && (
        <p className="m-2 rounded-md border border-rose-700 bg-rose-950/40 p-2 text-xs text-rose-200">
          save failed: {saveError}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        {state.kind === 'loading' && (
          <p className="p-4 text-sm text-[var(--tap-text-mute)]">Loading…</p>
        )}
        {state.kind === 'error' && (
          <p className="p-4 text-sm text-rose-200">Failed to read: {state.message}</p>
        )}
        {state.kind === 'too-big' && (
          <div className="space-y-3 p-4 text-sm">
            <p>This file is {formatBytes(state.size)} — too big for inline preview ({formatBytes(MAX_PREVIEW_BYTES)} max).</p>
            <p className="text-[var(--tap-text-mute)]">
              Use Download from the action menu to fetch it locally.
            </p>
          </div>
        )}
        {state.kind === 'binary' && (
          <div className="p-4 text-sm">
            <p>Binary file ({formatBytes(state.size)}). No inline preview.</p>
          </div>
        )}
        {state.kind === 'text' && (
          <Suspense
            fallback={
              <p className="p-4 text-sm text-[var(--tap-text-mute)]">Loading editor…</p>
            }
          >
            <LazyEditor
              key={path}
              initialDoc={state.original}
              filename={name}
              onChange={(doc) => setState((s) => (s.kind === 'text' ? { ...s, current: doc } : s))}
              onSaveShortcut={() => void onSave()}
              className="h-full w-full"
            />
          </Suspense>
        )}
      </div>
    </div>
  )
}

// ───────── helpers ─────────

function arrayBufferToBase64(buf: ArrayBuffer): string {
  let binary = ''
  const bytes = new Uint8Array(buf)
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK)
    binary += String.fromCharCode.apply(null, Array.from(slice))
  }
  return btoa(binary)
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function hasNullByte(bytes: Uint8Array): boolean {
  // Sample up to first 8 KB — enough to spot binary, cheap on big text files.
  const limit = Math.min(bytes.length, 8 * 1024)
  for (let i = 0; i < limit; i++) if (bytes[i] === 0) return true
  return false
}

function downloadBase64(b64: string, filename: string) {
  const bytes = base64ToUint8Array(b64)
  const blob = new Blob([bytes as unknown as BlobPart])
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
