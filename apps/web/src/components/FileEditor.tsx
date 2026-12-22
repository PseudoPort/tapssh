import { useEffect, useRef, useState } from 'react'
import type { FileVersion } from '@tapssh/shared'
import type { Editor } from './Editor'
import { basename, formatBytes } from '../lib/path'
import { saveBlob } from '../lib/save-blob'
import { SftpError, type SftpClient } from '../lib/sftp-client'
import { recoverFromStaleBuild } from '../lib/stale-build'
import { decodeText, encodeText, type TextFormat } from '../lib/text-file'
import { findDraft, useDraftsStore, type Draft } from '../store/drafts'
import { useUIStore } from '../store/ui'

const MAX_EDIT_BYTES = 256 * 1024

export interface FileEditorProps {
  client: SftpClient
  /** `user@host:port` */
  target: string
  path: string
  /** The session is over, so nothing can be saved to the server any more. */
  ended: boolean
  onClose: () => void
  onSaved: () => void
}

interface OpenFile {
  kind: 'open'
  Editor: typeof Editor
  initialText: string
  format: TextFormat
  onServer: SavedFile
}

/** What we know the server to have. The text is null when only a draft of it is known. */
interface SavedFile {
  text: string | null
  version: FileVersion
}

type State =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'too-big' | 'binary'; size: number }
  | OpenFile

/** Saves under way, by target and path. They go on when their editor is closed. */
const saves = new Map<string, Promise<void>>()

export function FileEditor({ client, target, path, ended, onClose, onSaved }: FileEditorProps) {
  const name = basename(path)
  const id = `${target}:${path}`
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const onServer = useRef<SavedFile | null>(null)
  const fontSize = useUIStore((s) => s.editorFontSize)
  const dirty = useDraftsStore((s) =>
    s.drafts.some((d) => d.target === target && d.path === path),
  )
  const { putDraft, dropDraft } = useDraftsStore.getState()

  useEffect(() => {
    let cancelled = false
    setState({ kind: 'loading' })
    Promise.resolve(saves.get(id))
      .then(() => openFile(client, target, path))
      .catch((err): State | null => {
        if (recoverFromStaleBuild(err)) return null
        if (err instanceof SftpError && err.code === 'too-big') {
          return { kind: 'too-big', size: err.size }
        }
        return { kind: 'failed', message: messageOf(err) }
      })
      .then((next) => {
        if (!next || cancelled) return
        if (next.kind === 'open') onServer.current = next.onServer
        setState(next)
      })
    return () => {
      cancelled = true
    }
  }, [client, target, path, id, attempt])

  function onChange(text: string) {
    if (state.kind !== 'open' || !onServer.current) return
    const { text: savedText, version } = onServer.current
    const { base = version, sent = [] } = findDraft(target, path) ?? {}
    // Back to what the server has, unless something else may have arrived there since.
    if (text === savedText && sent.length === 0) dropDraft(target, path)
    else putDraft({ target, path, text, format: state.format, base, sent })
  }

  async function save() {
    // One at a time: a second save would find a file that changed under it.
    if (!findDraft(target, path) || ended || saves.has(id)) return
    setSaving(true)
    setProblem(null)
    const save = sendDraft()
    saves.set(id, save)
    await save
    saves.delete(id)
    setSaving(false)
  }

  async function sendDraft() {
    const draft = findDraft(target, path)!
    const sentBefore = draft.sent.filter((text) => text !== draft.text)
    const sending = { ...draft, sent: [...sentBefore, draft.text] }
    putDraft(sending)
    try {
      const version = await writeDraft(client, sending)
      onServer.current = { text: draft.text, version }
      // Whatever was typed in the meantime is still unsaved.
      const latest = findDraft(target, path)
      if (latest && latest.text !== draft.text) putDraft({ ...latest, base: version, sent: [] })
      else dropDraft(target, path)
      onSaved()
    } catch (err) {
      // Without a clear no, it may have been saved all the same.
      const unclear =
        err instanceof SftpError && (err.code === 'connection-lost' || err.code === 'failed')
      const latest = findDraft(target, path)
      if (latest && !unclear) putDraft({ ...latest, sent: sentBefore })
      setProblem(messageOf(err))
    }
  }

  function close() {
    const draft = findDraft(target, path)
    const sending = saves.has(id) ? draft?.sent.at(-1) : undefined
    if (draft && draft.text !== sending) {
      if (!confirm('Discard unsaved changes?')) return
      if (sending === undefined) dropDraft(target, path)
      else putDraft({ ...draft, text: sending }) // In case that can't be saved.
    }
    onClose()
  }

  async function copy() {
    const text = findDraft(target, path)?.text ?? ''
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch (err) {
      setProblem(`Could not copy: ${messageOf(err)}`)
    }
  }

  function download() {
    const draft = findDraft(target, path)
    if (draft) saveBlob(new Blob([encodeText(draft.text, draft.format)]), name)
  }

  const readOnly = state.kind === 'open' && state.format.readOnly

  return (
    <div className="absolute inset-0 z-40 flex flex-col bg-[var(--tap-bg)]">
      <header className="flex items-center justify-between border-b border-[var(--tap-border)] bg-[var(--tap-bg-elev)] px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{name}</p>
          <p className="truncate text-[11px] text-[var(--tap-text-mute)]">{path}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {state.kind === 'open' && !readOnly && (
            <button
              type="button"
              className="rounded-md border border-sky-700 bg-sky-900/40 px-3 py-1 text-xs text-sky-100 disabled:opacity-50"
              disabled={!dirty || saving || ended}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
            </button>
          )}
          <button
            type="button"
            className="rounded-md border border-[var(--tap-border)] px-3 py-1 text-xs"
            onClick={close}
          >
            Close
          </button>
        </div>
      </header>
      {readOnly && (
        <p className="m-2 rounded-md border border-amber-700/60 bg-amber-950/40 p-2 text-xs text-amber-100">
          Read-only: this file isn&apos;t UTF-8 text, and saving it from here would damage it.
        </p>
      )}
      {dirty && (problem || ended) && (
        <div className="m-2 rounded-md border border-rose-700 bg-rose-950/40 p-2 text-xs text-rose-200">
          <p>
            {ended
              ? 'Not saved, and the session has ended. Your changes stay in this tab: connect to this server again and open Files to save them, or take them with you.'
              : `Not saved. ${problem}`}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="rounded-md border border-rose-700 px-3 py-1"
              onClick={() => void copy()}
            >
              {copied ? 'Copied' : 'Copy text'}
            </button>
            <button
              type="button"
              className="rounded-md border border-rose-700 px-3 py-1"
              onClick={download}
            >
              Download
            </button>
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        {state.kind === 'loading' && (
          <p className="p-4 text-sm text-[var(--tap-text-mute)]">Loading…</p>
        )}
        {state.kind === 'failed' && (
          <div className="space-y-3 p-4 text-sm">
            <p className="text-rose-200">Could not open this file: {state.message}</p>
            {!ended && (
              <button type="button" className="tap-btn" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </button>
            )}
          </div>
        )}
        {state.kind === 'too-big' && (
          <div className="space-y-3 p-4 text-sm">
            <p>This file is {formatBytes(state.size)} — too big for inline preview ({formatBytes(MAX_EDIT_BYTES)} max).</p>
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
        {state.kind === 'open' && (
          <state.Editor
            initialDoc={state.initialText}
            filename={name}
            fontSize={fontSize}
            readOnly={readOnly}
            keepCarriageReturns={state.format.lineEndings === 'mixed'}
            onChange={onChange}
            onSaveShortcut={() => void save()}
            className="h-full w-full"
          />
        )}
      </div>
    </div>
  )
}

async function openFile(client: SftpClient, target: string, path: string): Promise<State> {
  const loadingEditor = import('./Editor')
  loadingEditor.catch(() => {}) // Reported below, unless the file can't be read either.

  const draft = findDraft(target, path)
  if (draft) {
    const { Editor } = await loadingEditor
    return {
      kind: 'open',
      Editor,
      initialText: draft.text,
      format: draft.format,
      onServer: { text: null, version: draft.base },
    }
  }

  const { blob, stat } = await client.readFile(path, { maxBytes: MAX_EDIT_BYTES })
  const decoded = decodeText(new Uint8Array(await blob.arrayBuffer()))
  if (!decoded) return { kind: 'binary', size: blob.size }
  const { Editor } = await loadingEditor
  return {
    kind: 'open',
    Editor,
    initialText: decoded.text,
    format: decoded.format,
    onServer: { text: decoded.text, version: stat },
  }
}

/** Saves, but asks before replacing a version that didn't come from here. */
async function writeDraft(
  client: SftpClient,
  { path, text, format, base, sent }: Draft,
): Promise<FileVersion> {
  const bytes = encodeText(text, format)
  let known: FileVersion | undefined = base
  for (;;) {
    try {
      return await client.writeFile(path, bytes, { ifExists: 'replace', expect: known })
    } catch (err) {
      if (!(err instanceof SftpError) || err.code !== 'changed') throw err
    }
    // An earlier save may have worked, with only the answer lost on the way.
    const ours = sent.map((text) => encodeText(text, format))
    const current = await readCurrent(client, path, Math.max(...ours.map((o) => o.length)))
    if (current && hasContents(current, bytes)) return current.version
    if (!current || !ours.some((o) => hasContents(current, o))) {
      const question = current
        ? `${basename(path)} changed on the server after you opened it. Replace it with your version?`
        : `${basename(path)} is gone from the server. Save it again?`
      if (!confirm(question)) throw new Error('The file on the server is left as it is.')
    }
    known = current?.version
  }
}

interface CurrentFile {
  version: FileVersion
  /** null for more than `maxBytes`. */
  bytes: Uint8Array | null
}

/** Returns null for a file that is gone. */
async function readCurrent(
  client: SftpClient,
  path: string,
  maxBytes: number,
): Promise<CurrentFile | null> {
  try {
    const { blob, stat } = await client.readFile(path, { maxBytes })
    return { version: stat, bytes: new Uint8Array(await blob.arrayBuffer()) }
  } catch (err) {
    if (err instanceof SftpError && err.code === 'not-found') return null
    if (err instanceof SftpError && err.code === 'too-big') {
      return { version: await client.stat(path), bytes: null }
    }
    throw err
  }
}

function hasContents(file: CurrentFile, bytes: Uint8Array): boolean {
  return file.bytes?.length === bytes.length && file.bytes.every((byte, i) => byte === bytes[i])
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
