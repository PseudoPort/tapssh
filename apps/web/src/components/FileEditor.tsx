import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FileVersion } from '@tapssh/shared'
import { useBack } from '../lib/back'
import { copyText } from '../lib/clipboard'
import { formatBytes, formatTime } from '../lib/format'
import { useTouch } from '../lib/layout'
import { basename } from '../lib/path'
import { saveBlob } from '../lib/save-blob'
import { messageOf, SftpError, type SftpClient } from '../lib/sftp-client'
import { recoverFromStaleBuild } from '../lib/stale-build'
import { decodeText, encodeText, type TextFormat } from '../lib/text-file'
import { findDraft, useDraftsStore, type Draft } from '../store/drafts'
import { ask, choose } from '../store/questions'
import { useCramped, useUIStore } from '../store/ui'
import { Button, IconButton } from './Button'
import type { Editor } from './Editor'

const MAX_EDIT_BYTES = 256 * 1024

export interface FileEditorProps {
  client: SftpClient
  /** `user@host:port` */
  target: string
  path: string
  /** The session is over, so nothing can be saved to the server any more. */
  ended: boolean
  /** Of all open files, this is the one to look at. */
  active: boolean
  /** On a large screen: where to put its tab, and its button to save. */
  tabBar?: { tabs: HTMLElement; actions: HTMLElement }
  onActivate: () => void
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

export function FileEditor({
  client,
  target,
  path,
  ended,
  active,
  tabBar,
  onActivate,
  onClose,
  onSaved,
}: FileEditorProps) {
  const name = basename(path)
  const id = `${target}:${path}`
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<Date | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const onServer = useRef<SavedFile | null>(null)
  const fontSize = useUIStore((s) => s.editorFontSize)
  const look = useUIStore((s) => s.editorLook)
  const touch = useTouch()
  const cramped = useCramped()
  const dirty = useDraftsStore((s) => s.drafts.some((d) => d.target === target && d.path === path))
  const { putDraft, dropDraft } = useDraftsStore.getState()

  useBack(() => void close(), active && !tabBar)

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
      setSavedAt(new Date())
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

  async function close() {
    const draft = findDraft(target, path)
    const sending = saves.has(id) ? draft?.sent.at(-1) : undefined
    if (draft && draft.text !== sending) {
      const answer = await askAboutChanges(name, ended)
      if (answer === null) return
      if (answer === 'save') {
        await saves.get(id)
        await save()
        // The problem shows above the text.
        if (findDraft(target, path)) return
      } else if (answer === 'discard') {
        if (sending === undefined) dropDraft(target, path)
        else putDraft({ ...draft, text: sending }) // In case that can't be saved.
      }
    }
    onClose()
  }

  function download() {
    const draft = findDraft(target, path)
    if (draft) saveBlob(new Blob([encodeText(draft.text, draft.format)]), name)
  }

  const readOnly = state.kind === 'open' && state.format.readOnly
  const status = saving
    ? 'Saving…'
    : dirty
      ? 'Not saved yet'
      : savedAt
        ? `Saved ${formatTime(savedAt)}`
        : readOnly
          ? 'Read-only'
          : ''
  const saveButton = state.kind === 'open' && !readOnly && (
    <Button
      tone="yellow"
      className={tabBar ? 'min-h-[42px] text-[17px]' : 'min-h-[48px]'}
      disabled={!dirty || saving || ended}
      onClick={() => void save()}
    >
      Save
    </Button>
  )
  const statusColour = dirty ? 'text-[#94500a]' : 'text-brown'

  return (
    <section
      aria-label={name}
      className={`parchment absolute inset-0 flex flex-col ${active ? '' : 'invisible'}`}
      inert={!active}
    >
      {tabBar ? (
        <>
          {createPortal(
            <div
              className={`flex shrink-0 items-center border-r-2 border-sand ${active ? 'bg-gold/70' : ''}`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="flex h-full max-w-[220px] cursor-pointer items-center gap-2 pl-4 font-extrabold"
                title={path}
                onClick={onActivate}
              >
                <span className="truncate">{name}</span>
                {dirty && (
                  <span
                    title="Not saved yet"
                    className="size-2.5 shrink-0 rounded-full bg-[#e8791a]"
                  />
                )}
              </button>
              <IconButton
                icon="x"
                label={`Close ${name}`}
                iconSize={15}
                className="min-w-9"
                onClick={() => void close()}
              />
            </div>,
            tabBar.tabs,
          )}
          {active &&
            createPortal(
              <>
                <span role="status" className={`text-[15px] whitespace-nowrap ${statusColour}`}>
                  {status}
                </span>
                {saveButton}
              </>,
              tabBar.actions,
            )}
        </>
      ) : (
        !cramped && (
          <header className="flex min-h-[60px] shrink-0 items-center gap-1 border-b-2 border-sand py-1 pr-2.5 pl-1">
            <IconButton icon="x" label="Close the file" onClick={() => void close()} />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[17px] leading-tight font-extrabold" title={path}>
                {name}
              </h2>
              <p
                role="status"
                className={`text-[14.5px] leading-tight font-extrabold ${statusColour}`}
              >
                {status}
              </p>
            </div>
            {saveButton}
          </header>
        )
      )}
      {readOnly && (
        <p className="shrink-0 border-b-2 border-sand bg-butter px-4 py-2 text-[15px] leading-snug">
          This file isn’t UTF-8 text, and saving it from here would damage it. You can only read it.
        </p>
      )}
      {dirty && (problem || ended) && (
        <div
          role="alert"
          className="shrink-0 border-b-2 border-sand bg-[#ffd9cf] px-4 pt-2 pb-2.5 text-[15px] leading-snug text-rust"
        >
          <p>
            {ended
              ? 'Not saved, and the session has ended. Your changes stay in this tab: connect to this server again and open Files to save them, or take them with you.'
              : `Not saved. ${problem}`}
          </p>
          <div className="mt-2 flex gap-2 text-ink">
            <button
              type="button"
              className="key h-11 px-3.5 text-[15px]"
              onClick={() => void copyText(findDraft(target, path)?.text ?? '')}
            >
              Copy text
            </button>
            <button type="button" className="key h-11 px-3.5 text-[15px]" onClick={download}>
              Download
            </button>
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1">
        {state.kind === 'loading' && <p className="late p-4 text-brown">Opening {name}…</p>}
        {state.kind === 'failed' && (
          <div className="space-y-3 p-4">
            <p>Could not open this file: {state.message}</p>
            {!ended && <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
          </div>
        )}
        {state.kind === 'too-big' && (
          <p className="p-4 leading-snug">
            This file is {formatBytes(state.size)}, and the editor takes up to{' '}
            {formatBytes(MAX_EDIT_BYTES)}. Its menu in the list has a Download.
          </p>
        )}
        {state.kind === 'binary' && (
          <p className="p-4 leading-snug">
            This is no text ({formatBytes(state.size)}), so there is nothing to edit. Its menu in
            the list has a Download.
          </p>
        )}
        {state.kind === 'open' && (
          <state.Editor
            initialDoc={state.initialText}
            filename={name}
            fontSize={fontSize}
            look={look}
            keys={touch}
            saveKey={cramped}
            readOnly={readOnly}
            keepCarriageReturns={state.format.lineEndings === 'mixed'}
            onChange={onChange}
            onSaveShortcut={() => void save()}
          />
        )}
      </div>
    </section>
  )
}

/** Resolves to null if the file stays open. */
async function askAboutChanges(
  name: string,
  ended: boolean,
): Promise<'save' | 'keep' | 'discard' | null> {
  const answer = await choose({
    title: ended ? 'Keep your changes?' : 'Save your changes?',
    text: ended
      ? `${name} can’t be saved, because the session has ended. The changes can stay in this tab until you connect again.`
      : `${name} has changes that are not on the server yet.`,
    choices: [
      { label: ended ? 'Keep them for later' : 'Save and close' },
      { label: 'Discard', tone: 'plain-danger' },
      { label: 'Keep editing' },
    ],
  })
  if (answer === 0) return ended ? 'keep' : 'save'
  return answer === 1 ? 'discard' : null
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
      const name = basename(path)
      const agreed = await ask(
        current
          ? {
              title: `${name} changed on the server`,
              text: 'That happened after you opened it. Your version would replace what is there now.',
              yes: 'Replace it with mine',
              no: 'Leave it',
              danger: true,
            }
          : {
              title: `${name} is gone from the server`,
              text: 'Someone removed or renamed it after you opened it.',
              yes: 'Save it again',
              no: 'Leave it',
            },
      )
      if (!agreed) throw new Error('The file on the server is left as it is.')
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
