import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { useLayout } from '../lib/layout'
import { SftpClient } from '../lib/sftp-client'
import { onWake } from '../lib/wake'
import type { StoredSession } from '../store/running'
import { useSessionStore } from '../store/session'
import { useCramped, useUIStore, type Panes } from '../store/ui'
import { Button, RoundButton } from './Button'
import { FileEditor } from './FileEditor'
import { Files } from './Files'
import { Icon, type IconName } from './Icon'
import { BuildingPicture } from './Picture'
import { useServerLists } from './ServerLists'
import { end } from './ServerMenu'
import { SessionMenu } from './SessionMenu'
import { Segments } from './Field'
import { Terminal } from './Terminal'

/**
 * Terminal, files and editor of one session. They stay where they are in every
 * layout, so that turning the phone loses nothing.
 */
export function Workspace({ session, visible }: { session: StoredSession; visible: boolean }) {
  const layout = useLayout()
  const desktop = layout === 'desktop'
  const cramped = useCramped()
  const tab = useUIStore((s) => s.tab)
  const panes = useUIStore((s) => s.panes)
  const choose = useUIStore((s) => s.choose)
  const ended = useSessionStore((s) => s.ended !== null)

  const client = useMemo(() => new SftpClient(session.sessionId), [session.sessionId])
  useEffect(() => {
    client.open()
    const stopWaking = onWake(() => client.wake())
    return () => {
      stopWaking()
      client.close()
    }
  }, [client])

  const [openFiles, setOpenFiles] = useState<string[]>([])
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [saves, setSaves] = useState(0)
  const [tabs, setTabs] = useState<HTMLElement | null>(null)
  const [actions, setActions] = useState<HTMLElement | null>(null)

  const openFile = useCallback(
    (path: string) => {
      setOpenFiles((files) => (files.includes(path) ? files : [...files, path]))
      setActiveFile(path)
      const { panes } = useUIStore.getState()
      if (!panes.editor) choose('panes', { ...panes, editor: true })
    },
    [choose],
  )

  function closeFile(path: string) {
    const rest = openFiles.filter((file) => file !== path)
    setOpenFiles(rest)
    // A phone goes back to the list.
    if (path === activeFile) setActiveFile(desktop ? (rest.at(-1) ?? null) : null)
  }

  const editing = activeFile !== null
  const shows = desktop
    ? { files: panes.files, editor: panes.editor && openFiles.length > 0, terminal: panes.terminal }
    : {
        files: tab === 'files' && !editing,
        editor: tab === 'files' && editing,
        terminal: tab === 'terminal',
      }

  const bar = (keys: ReactNode) =>
    layout === 'landscape' ? <LandscapeBar session={session}>{keys}</LandscapeBar> : keys

  return (
    <div
      className={`absolute inset-0 flex flex-col ${visible ? '' : 'invisible'}`}
      inert={!visible}
    >
      {desktop && <DesktopHeader session={session} hasFiles={openFiles.length > 0} />}
      {layout === 'phone' && <PhoneHeader session={session} />}
      <div
        className={`relative min-h-0 flex-1 ${desktop ? 'grid' : ''}`}
        style={desktop ? gridFor(shows, panes) : undefined}
      >
        <Pane name="files" desktop={desktop} visible={shows.files}>
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1">
              <Files
                client={client}
                target={session.target}
                ended={ended}
                saves={saves}
                openFiles={openFiles}
                activeFile={activeFile}
                onOpenFile={openFile}
              />
            </div>
            {layout === 'landscape' && !cramped && bar(null)}
          </div>
        </Pane>
        <Splitter
          name="split-x"
          shown={desktop && shows.files && (shows.editor || shows.terminal)}
          value={panes.filesWidth}
          min={260}
          max={640}
          onChange={(filesWidth) => choose('panes', { ...panes, filesWidth })}
        />
        <Pane name="editor" desktop={desktop} visible={shows.editor}>
          <div className="flex h-full flex-col">
            {desktop && (
              <div className="parchment flex h-[50px] shrink-0 items-stretch border-b-2 border-sand">
                <div
                  ref={setTabs}
                  role="tablist"
                  aria-label="Open files"
                  className="no-scrollbar flex min-w-0 flex-1 overflow-x-auto"
                />
                <div ref={setActions} className="flex shrink-0 items-center gap-3 px-2" />
              </div>
            )}
            <div className="relative min-h-0 flex-1">
              {(!desktop || (tabs && actions)) &&
                openFiles.map((path) => (
                  <FileEditor
                    key={path}
                    client={client}
                    target={session.target}
                    path={path}
                    ended={ended}
                    active={visible && shows.editor && path === activeFile}
                    tabBar={desktop && tabs && actions ? { tabs, actions } : undefined}
                    onActivate={() => setActiveFile(path)}
                    onClose={() => closeFile(path)}
                    onSaved={() => setSaves((n) => n + 1)}
                  />
                ))}
            </div>
            {layout === 'landscape' && !cramped && bar(null)}
          </div>
        </Pane>
        <Splitter
          name="split-y"
          shown={desktop && shows.editor && shows.terminal}
          value={panes.terminalHeight}
          min={15}
          max={85}
          onChange={(terminalHeight) => choose('panes', { ...panes, terminalHeight })}
        />
        <Pane name="terminal" desktop={desktop} visible={shows.terminal}>
          <Terminal session={session} visible={visible && shows.terminal} bar={bar} />
        </Pane>
      </div>
    </div>
  )
}

/**
 * Appears on its first visit, and from then on stays alive with its size while
 * others show, so that switching loses neither the scrollback nor an open file.
 */
function Pane({
  name,
  desktop,
  visible,
  children,
}: {
  name: string
  desktop: boolean
  visible: boolean
  children: ReactNode
}) {
  const [visited, setVisited] = useState(visible)
  if (visible && !visited) setVisited(true)
  return (
    <div
      className={`${desktop ? 'relative min-h-0 min-w-0 overflow-hidden' : 'absolute inset-0'} ${visible ? '' : desktop ? 'hidden' : 'invisible'}`}
      style={desktop ? { gridArea: name } : undefined}
      inert={!visible}
    >
      {visited && children}
    </div>
  )
}

const SPLITTER = '10px'

function gridFor(
  shows: { files: boolean; editor: boolean; terminal: boolean },
  { filesWidth, terminalHeight }: Panes,
) {
  const right = [
    shows.editor && 'editor',
    shows.editor && shows.terminal && 'split-y',
    shows.terminal && 'terminal',
  ].filter((name) => name !== false)
  const rows = right.length === 3 ? `minmax(0,1fr) ${SPLITTER} ${terminalHeight}%` : 'minmax(0,1fr)'
  if (right.length === 0) return { gridTemplate: '"files" minmax(0,1fr) / minmax(0,1fr)' }
  const columns = shows.files ? `${filesWidth}px ${SPLITTER} minmax(0,1fr)` : 'minmax(0,1fr)'
  return {
    gridTemplateAreas: right
      .map((name) => (shows.files ? `"files split-x ${name}"` : `"${name}"`))
      .join(' '),
    gridTemplateRows: rows,
    gridTemplateColumns: columns,
  }
}

/** Between two panes, to give one of them more space. */
function Splitter({
  name,
  shown,
  value,
  min,
  max,
  onChange,
}: {
  name: 'split-x' | 'split-y'
  shown: boolean
  /** Pixels from the left, or percent from below. */
  value: number
  min: number
  max: number
  onChange: (value: number) => void
}) {
  const start = useRef<{ position: number; value: number; perPixel: number } | null>(null)
  if (!shown) return null
  const vertical = name === 'split-x'
  const clamp = (value: number) => Math.round(Math.min(max, Math.max(min, value)))
  const position = (ev: PointerEvent) => (vertical ? ev.clientX : ev.clientY)
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={vertical ? 'Width of the files' : 'Height of the terminal'}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      className={`flex touch-none items-center justify-center bg-sea ${vertical ? 'cursor-col-resize border-x-2' : 'cursor-row-resize border-y-2'} border-ink focus-visible:rounded-none`}
      style={{ gridArea: name }}
      onPointerDown={(ev) => {
        ev.preventDefault()
        ev.currentTarget.setPointerCapture(ev.pointerId)
        const height = ev.currentTarget.parentElement!.clientHeight
        start.current = { position: position(ev), value, perPixel: vertical ? 1 : -100 / height }
      }}
      onPointerMove={(ev) => {
        if (!start.current) return
        const moved = position(ev) - start.current.position
        onChange(clamp(start.current.value + moved * start.current.perPixel))
      }}
      onLostPointerCapture={() => (start.current = null)}
      onKeyDown={(ev) => {
        const step = { ArrowLeft: -16, ArrowRight: 16, ArrowUp: 4, ArrowDown: -4 }[ev.key]
        if (step) onChange(clamp(value + step))
      }}
    >
      <span className={`rounded-full bg-cream/70 ${vertical ? 'h-11 w-[3px]' : 'h-[3px] w-11'}`} />
    </div>
  )
}

/** What the server is called now, and its building. */
function useServerOf(session: StoredSession) {
  const found = useServerLists()?.running.find((r) => r.session.sessionId === session.sessionId)
  const ended = useSessionStore((s) => s.ended !== null)
  return {
    name: found?.name ?? session.serverLabel,
    building: found?.server?.building,
    lit: !ended,
  }
}

const TABS: { value: 'terminal' | 'files'; label: string }[] = [
  { value: 'terminal', label: 'Terminal' },
  { value: 'files', label: 'Files' },
]

function PhoneHeader({ session }: { session: StoredSession }) {
  const { tab, setTab, showHome } = useUIStore()
  return (
    <header className="head safe-top shrink-0">
      <div className="flex h-[66px] items-center gap-1.5 px-2 pb-1">
        <RoundButton
          icon="back"
          label="Back to servers"
          className="size-[44px]"
          iconSize={22}
          onClick={showHome}
        />
        <SessionButton session={session} />
        <Segments
          label="View"
          className="min-h-[48px] w-[162px] shrink-0 text-base"
          options={TABS}
          value={tab}
          onChange={setTab}
        />
      </div>
    </header>
  )
}

/** The name of the server, which opens the list of sessions. */
function SessionButton({ session, small = false }: { session: StoredSession; small?: boolean }) {
  const [open, setOpen] = useState(false)
  const { name, building, lit } = useServerOf(session)
  return (
    <>
      <button
        type="button"
        className="plain min-w-0 flex-1 justify-start gap-1 text-cream"
        aria-label={`Sessions, now ${name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span className="max-[374px]:hidden">
          <BuildingPicture building={building} lit={lit} width={small ? 34 : 38} />
        </span>
        <span
          className={`outlined truncate px-0.5 py-1 font-fun font-normal ${small ? 'max-w-[110px] text-[17px]' : 'text-[19px]'}`}
        >
          {name}
        </span>
        <Icon name="down" size={14} weight={4} />
      </button>
      {open && <SessionMenu session={session} name={name} onClose={() => setOpen(false)} />}
    </>
  )
}

/** On its side, a phone has room for a single bar. */
function LandscapeBar({ session, children }: { session: StoredSession; children: ReactNode }) {
  const { tab, setTab, showHome } = useUIStore()
  const other = TABS.find(({ value }) => value !== tab)!
  return (
    <nav className="deck safe-x shrink-0" aria-label="Workspace">
      <div className="flex items-center gap-2 px-3 pt-3 pb-[max(5px,var(--safe-bottom))]">
        <RoundButton
          icon="back"
          label="Back to servers"
          className="size-[44px]"
          iconSize={22}
          onClick={showHome}
        />
        <div className="flex min-w-0 shrink">
          <SessionButton session={session} small />
        </div>
        <div className="min-w-0 flex-1">{children}</div>
        <button type="button" className="key shrink-0 px-3.5" onClick={() => setTab(other.value)}>
          <Icon name={other.value === 'files' ? 'folder' : 'terminal'} size={20} />
          {other.label}
        </button>
      </div>
    </nav>
  )
}

const TOGGLES: { pane: 'files' | 'editor' | 'terminal'; label: string; icon: IconName }[] = [
  { pane: 'files', label: 'Files', icon: 'folder' },
  { pane: 'editor', label: 'Editor', icon: 'pencil' },
  { pane: 'terminal', label: 'Terminal', icon: 'terminal' },
]

function DesktopHeader({ session, hasFiles }: { session: StoredSession; hasFiles: boolean }) {
  const { panes, choose } = useUIStore()
  const { name, building, lit } = useServerOf(session)
  const ended = useSessionStore((s) => s.ended !== null)
  return (
    <header className="head flex h-[66px] shrink-0 items-center gap-3 px-4 pb-1.5">
      <BuildingPicture building={building} lit={lit} width={44} />
      <h2 className="outlined truncate py-1 pl-0.5 font-fun text-[22px] font-normal text-cream">
        {name}
      </h2>
      <p className="on-water min-w-0 flex-1 truncate">{session.target.replace(/:22$/, '')}</p>
      <div role="group" aria-label="Panes" className="button min-h-[46px] gap-0 p-0 text-[16px]">
        {TOGGLES.map(({ pane, label, icon }) => {
          const missing = pane === 'editor' && !hasFiles
          const on = panes[pane] && !missing
          return (
            <button
              key={pane}
              type="button"
              aria-pressed={on}
              disabled={missing}
              title={missing ? 'Open a file first' : undefined}
              className={`${on ? 'button button-yellow' : 'inline-flex cursor-pointer items-center gap-[7px] disabled:cursor-default disabled:opacity-50'} -m-px min-h-[inherit] self-stretch px-4 pb-[7px]`}
              onClick={() => choose('panes', { ...panes, [pane]: !panes[pane] })}
            >
              <Icon name={icon} size={18} weight={3.2} />
              {label}
            </button>
          )
        })}
      </div>
      {!ended && (
        <Button className="min-h-[46px] text-[16px]" onClick={() => void end(session, name)}>
          Disconnect
        </Button>
      )}
    </header>
  )
}
