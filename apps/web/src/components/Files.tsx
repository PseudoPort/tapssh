import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { SftpEntry } from '@tapssh/shared'
import { describe, isDirectory, isLink, pictureOf, shortPath, sortEntries } from '../lib/entries'
import { formatBytes } from '../lib/format'
import { useLayout } from '../lib/layout'
import { basename, dirname, joinPath } from '../lib/path'
import { messageOf, SftpError, type SftpClient } from '../lib/sftp-client'
import { useDraftsStore } from '../store/drafts'
import { askText, tell } from '../store/questions'
import { useUIStore } from '../store/ui'
import { IconButton } from './Button'
import { FileMenu } from './FileMenu'
import { FolderMenu, SortMenu } from './FolderMenus'
import { Icon, type IconName } from './Icon'
import { Picture } from './Picture'
import { NameTakenSheet, TransferStrip, useTransfers } from './Transfers'

/** What a relative path starts from. */
const HOME = '.'

/** What went wrong. */
export interface Trouble {
  message: string
  retry?: () => void
}

interface FilesProps {
  client: SftpClient
  /** `user@host:port` */
  target: string
  /** The session is over, so there is nothing to list any more. */
  ended: boolean
  /** Goes up whenever the editor has saved something. */
  saves: number
  /** Paths of the files in the editor. */
  openFiles: string[]
  /** The one that shows. */
  activeFile: string | null
  onOpenFile: (path: string) => void
}

/** The files on the server, one folder at a time. */
export function Files({
  client,
  target,
  ended,
  saves,
  openFiles,
  activeFile,
  onOpenFile,
}: FilesProps) {
  const layout = useLayout()
  const sorting = useUIStore((s) => s.fileSorting)
  const [home, setHome] = useState<string | null>(null)
  /** null until the first folder is there. */
  const [folder, setFolder] = useState<{ path: string; entries: SftpEntry[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [trouble, setTrouble] = useState<Trouble | null>(null)
  /** The name of an entry that something is being done with. */
  const [busy, setBusy] = useState<string | null>(null)
  /** null while nobody searches. */
  const [search, setSearch] = useState<string | null>(null)
  const [menu, setMenu] = useState<
    | { kind: 'folder' | 'sort'; anchor: DOMRect }
    | { kind: 'entry'; entry: SftpEntry; anchor: DOMRect }
    | null
  >(null)
  const [dropping, setDropping] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  // Only the paths: their text changes with every key that is typed in the editor.
  const unsaved = useDraftsStore(
    useShallow((s) =>
      s.drafts.filter((d) => d.target === target && !openFiles.includes(d.path)).map((d) => d.path),
    ),
  )

  const cwd = folder?.path ?? '/'
  const cwdRef = useRef(cwd)
  /** Counts folder loads, so that a slow answer can't replace a newer one. */
  const lastLoad = useRef(0)

  const loadPath = useCallback(
    async (path: string) => {
      const load = ++lastLoad.current
      setLoading(true)
      setTrouble(null)
      try {
        const found = await client.list(path)
        if (load !== lastLoad.current) return
        if (path === HOME) setHome(found.path)
        if (found.path !== cwdRef.current) setSearch(null)
        cwdRef.current = found.path
        setFolder(found)
      } catch (err) {
        if (load !== lastLoad.current) return
        // Not every account has a home folder that exists.
        const missing = err instanceof SftpError && ['not-found', 'denied'].includes(err.code)
        if (path === HOME && missing) return loadPath('/')
        setTrouble({ message: messageOf(err), retry: () => void loadPath(path) })
      }
      setLoading(false)
    },
    [client],
  )
  const refresh = useCallback(() => loadPath(cwdRef.current), [loadPath])

  useEffect(() => {
    if (!ended) void loadPath(HOME)
  }, [loadPath, ended])

  useEffect(() => {
    if (saves > 0) void refresh()
  }, [saves, refresh])

  const entries = useMemo(() => {
    const wanted = (search ?? '').trim().toLowerCase()
    const found = (folder?.entries ?? []).filter((e) => e.name.toLowerCase().includes(wanted))
    return sortEntries(found, sorting)
  }, [folder, search, sorting])

  const openEntry = useCallback(
    async (entry: SftpEntry) => {
      const path = joinPath(cwd, entry.name)
      if (isDirectory(entry)) return loadPath(path)
      if (isLink(entry)) {
        // Whether to browse or to open it depends on what the link points to.
        setBusy(entry.name)
        setTrouble(null)
        try {
          const { kind } = await client.stat(path)
          if (kind === 'directory') return await loadPath(path)
        } catch (err) {
          const broken = err instanceof SftpError && err.code === 'not-found'
          return setTrouble(
            broken
              ? { message: `${entry.name} is a link to something that doesn’t exist.` }
              : { message: messageOf(err), retry: () => void openEntry(entry) },
          )
        } finally {
          setBusy(null)
        }
      }
      onOpenFile(path)
    },
    [client, cwd, loadPath, onOpenFile],
  )

  const showMenu = useCallback(
    (entry: SftpEntry, anchor: DOMRect) => setMenu({ kind: 'entry', entry, anchor }),
    [],
  )

  /** Runs something that changes the folder, and shows the folder as it is after that. */
  async function change(name: string, action: () => Promise<void>) {
    setBusy(name)
    setTrouble(null)
    try {
      await action()
      await refresh()
    } catch (err) {
      setTrouble({ message: messageOf(err) })
    } finally {
      setBusy(null)
    }
  }

  async function makeFolder() {
    const name = await askText({
      title: 'New folder',
      yes: 'Create',
      input: { label: 'Name', value: '' },
    })
    if (name) void change(name, () => client.mkdir(joinPath(cwd, name)))
  }

  async function makeFile() {
    const name = await askText({
      title: 'New file',
      yes: 'Create',
      input: { label: 'Name', value: '', placeholder: 'notes.txt' },
    })
    if (!name) return
    const path = joinPath(cwd, name)
    await change(name, async () => {
      try {
        await client.writeFile(path, new Uint8Array(), { ifExists: 'fail' })
      } catch (err) {
        if (err instanceof SftpError && err.code === 'exists') {
          throw new Error(`${name} is already here.`)
        }
        throw err
      }
      onOpenFile(path)
    })
  }

  async function rename(entry: SftpEntry) {
    if (await isInUse(entry)) return
    const name = await askText({
      title: `Rename ${entry.name}`,
      yes: 'Rename',
      input: { label: 'New name', value: entry.name },
    })
    if (!name || name === entry.name) return
    void change(entry.name, () => client.rename(joinPath(cwd, entry.name), joinPath(cwd, name)))
  }

  async function remove(entry: SftpEntry) {
    if (await isInUse(entry)) return
    const path = joinPath(cwd, entry.name)
    void change(entry.name, () => (isDirectory(entry) ? client.rmdir(path) : client.unlink(path)))
  }

  /** The editor would lose track of a file that moves away under it. */
  async function isInUse(entry: SftpEntry): Promise<boolean> {
    const path = joinPath(cwd, entry.name)
    const open = openFiles.find((file) => file === path || file.startsWith(`${path}/`))
    if (!open) return false
    await tell(`${basename(open)} is open in the editor`, 'Close it there first.')
    return true
  }

  const transfers = useTransfers({
    client,
    names: folder?.entries,
    onTrouble: setTrouble,
    onUploaded: refresh,
  })
  const upload = (files: FileList | null) => {
    if (files?.length) void transfers.upload([...files], cwd)
  }

  const drop = {
    onDragOver: (ev: DragEvent) => {
      if (!ev.dataTransfer.types.includes('Files')) return
      ev.preventDefault()
      setDropping(true)
    },
    onDragLeave: (ev: DragEvent) => {
      if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) setDropping(false)
    },
    onDrop: (ev: DragEvent) => {
      ev.preventDefault()
      setDropping(false)
      if (!transfers.transfer) upload(ev.dataTransfer.files)
    },
  }

  const shown = shortPath(cwd, home)
  const compact = layout !== 'phone'
  const actions = [
    {
      icon: 'upload',
      label: 'Upload',
      run: () => fileInput.current!.click(),
      off: !!transfers.transfer,
    },
    { icon: 'folderPlus', label: 'New folder', run: () => void makeFolder(), off: false },
    { icon: 'filePlus', label: 'New file', run: () => void makeFile(), off: false },
  ] satisfies { icon: IconName; label: string; run: () => void; off: boolean }[]

  return (
    <div className="parchment relative flex h-full flex-col" {...(ended ? {} : drop)}>
      {!ended && (
        <div
          className={`flex shrink-0 items-center border-b-2 border-sand px-1 ${layout === 'desktop' ? 'h-[50px] [&_.plain]:min-w-9' : 'h-[54px]'}`}
        >
          {search === null ? (
            <>
              <IconButton
                icon={compact ? 'up' : 'upFolder'}
                label="Up one folder"
                iconSize={compact ? 20 : 25}
                disabled={cwd === '/'}
                onClick={() => void loadPath(dirname(cwd))}
              />
              <button
                type="button"
                className="plain min-w-0 flex-1 justify-start gap-1.5 px-1.5"
                aria-label={`Folder ${shown}, choose another`}
                aria-haspopup="dialog"
                onClick={(ev) =>
                  setMenu({ kind: 'folder', anchor: ev.currentTarget.getBoundingClientRect() })
                }
              >
                {/* The end of a long path says more than its beginning. */}
                <span className="truncate font-mono text-base font-bold [direction:rtl]">
                  <bdi>{shown}</bdi>
                </span>
                <Icon name="down" size={16} />
              </button>
              <IconButton
                icon="search"
                label="Search in this folder"
                onClick={() => setSearch('')}
              />
              <IconButton
                icon="sort"
                label="Sort"
                onClick={(ev) =>
                  setMenu({ kind: 'sort', anchor: ev.currentTarget.getBoundingClientRect() })
                }
              />
              {compact &&
                actions
                  .filter(({ label }) => layout === 'landscape' || label !== 'Upload')
                  .map(({ icon, label, run, off }) => (
                    <IconButton
                      key={label}
                      icon={icon}
                      label={label}
                      disabled={off}
                      onClick={run}
                    />
                  ))}
            </>
          ) : (
            <>
              <Icon name="search" size={20} className="mx-3 text-brown" />
              <input
                type="search"
                aria-label="Search in this folder"
                placeholder={`Search in ${shown}`}
                className="h-11 min-w-0 flex-1 appearance-none bg-transparent font-bold outline-none placeholder:text-brown focus-visible:shadow-none"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                value={search}
                onChange={(ev) => setSearch(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Escape') setSearch(null)
                }}
              />
              <IconButton icon="x" label="Stop searching" onClick={() => setSearch(null)} />
            </>
          )}
        </div>
      )}
      {trouble && !ended && <TroubleStrip {...trouble} onClose={() => setTrouble(null)} />}
      {unsaved.length > 0 && (
        <div className="shrink-0 border-b-2 border-sand bg-butter px-4 py-2 text-[15px]">
          <p className="text-brown">Not saved yet:</p>
          {unsaved.map((path) => (
            <button
              key={path}
              type="button"
              className="block min-h-9 w-full cursor-pointer truncate text-left font-extrabold underline"
              onClick={() => onOpenFile(path)}
            >
              {shortPath(path, home)}
            </button>
          ))}
        </div>
      )}
      {ended ? (
        <p className="p-6 text-center">The session has ended. Connect again to see the files.</p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" aria-busy={loading}>
          {!folder && loading && <p className="late p-4 text-brown">Opening the folder…</p>}
          {folder && entries.length === 0 && (
            <p className="p-4 text-brown">
              {search?.trim()
                ? `Nothing here is called “${search.trim()}”.`
                : 'This folder is empty.'}
            </p>
          )}
          <EntryList
            entries={entries}
            busy={busy}
            compact={layout === 'desktop'}
            activeName={activeFile && dirname(activeFile) === cwd ? basename(activeFile) : null}
            onOpen={openEntry}
            onMenu={showMenu}
          />
        </div>
      )}
      {!ended && <TransferStrip {...transfers} />}
      {!ended && layout === 'desktop' && (
        <button
          type="button"
          className={`m-3 flex min-h-[62px] shrink-0 cursor-pointer items-center justify-center gap-2.5 rounded-2xl border-[2.5px] border-dashed text-[15px] font-extrabold disabled:opacity-50 ${dropping ? 'border-ink bg-gold' : 'border-sand text-brown hover:bg-butter'}`}
          disabled={!!transfers.transfer}
          onClick={() => fileInput.current!.click()}
        >
          <Icon name="upload" size={21} />
          Drop files here, or click to choose
        </button>
      )}
      {!ended && layout === 'phone' && (
        <div className="deck flex shrink-0 gap-2 px-3 pt-[15px] pb-[max(12px,var(--safe-bottom))]">
          {actions.map(({ icon, label, run, off }) => (
            <button
              key={label}
              type="button"
              className={`button min-h-[62px] min-w-0 flex-1 flex-col gap-0.5 px-1 text-[15px] ${icon === 'upload' ? 'button-yellow' : ''}`}
              disabled={off}
              onClick={run}
            >
              <Icon name={icon} size={23} />
              {label}
            </button>
          ))}
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        multiple
        aria-label="Files to upload"
        className="hidden"
        onChange={(ev) => {
          upload(ev.target.files)
          ev.target.value = ''
        }}
      />
      {!ended && menu?.kind === 'folder' && (
        <FolderMenu
          path={cwd}
          home={home}
          anchor={menu.anchor}
          onChoose={(path) => void loadPath(path)}
          onClose={() => setMenu(null)}
        />
      )}
      {!ended && menu?.kind === 'sort' && (
        <SortMenu
          anchor={menu.anchor}
          onRefresh={() => void refresh()}
          onClose={() => setMenu(null)}
        />
      )}
      {!ended && menu?.kind === 'entry' && (
        <FileMenu
          entry={menu.entry}
          path={joinPath(cwd, menu.entry.name)}
          anchor={menu.anchor}
          transferring={!!transfers.transfer}
          onOpen={() => void openEntry(menu.entry)}
          onDownload={() =>
            void transfers.download(joinPath(cwd, menu.entry.name), menu.entry.size ?? 0)
          }
          onRename={() => void rename(menu.entry)}
          onDelete={() => void remove(menu.entry)}
          onClose={() => setMenu(null)}
        />
      )}
      {!ended && transfers.nameTaken && <NameTakenSheet {...transfers.nameTaken} />}
    </div>
  )
}

function TroubleStrip({ message, retry, onClose }: Trouble & { onClose: () => void }) {
  return (
    <div
      role="alert"
      className="flex shrink-0 items-center gap-2 border-b-2 border-sand bg-[#ffd9cf] py-1 pr-1 pl-4 text-[15px] text-rust"
    >
      <p className="min-w-0 flex-1 py-1.5 leading-snug wrap-anywhere">{message}</p>
      {retry && (
        <button type="button" className="key h-11 px-3 text-[15px] text-ink" onClick={retry}>
          Try again
        </button>
      )}
      <IconButton icon="x" label="Dismiss" iconSize={18} onClick={onClose} />
    </div>
  )
}

interface EntryListProps {
  entries: SftpEntry[]
  busy: string | null
  compact: boolean
  activeName: string | null
  onOpen: (entry: SftpEntry) => Promise<void>
  onMenu: (entry: SftpEntry, anchor: DOMRect) => void
}

/** Apart from the rest, because a folder can have thousands of entries. */
const EntryList = memo(function EntryList({
  entries,
  busy,
  compact,
  activeName,
  onOpen,
  onMenu,
}: EntryListProps) {
  return (
    <ul className={compact ? 'py-1.5' : ''}>
      {entries.map((entry) => {
        const more = (
          <IconButton
            icon="dots"
            label={`More for ${entry.name}`}
            className={
              compact
                ? 'absolute right-1 min-h-[34px] min-w-[34px] opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
                : 'mr-1'
            }
            iconSize={compact ? 18 : 22}
            onClick={(ev) => onMenu(entry, ev.currentTarget.getBoundingClientRect())}
          />
        )
        if (compact) {
          return (
            <li
              key={entry.name}
              className={`group relative flex items-center [contain-intrinsic-size:auto_38px] [content-visibility:auto] ${entry.name === activeName ? 'bg-gold/60' : 'hover:bg-sand/25'} ${entry.name === busy ? 'opacity-50' : ''}`}
            >
              <button
                type="button"
                className="flex min-h-[38px] min-w-0 flex-1 cursor-pointer items-center gap-2.5 pr-3.5 pl-3.5 text-left"
                title={describe(entry)}
                onClick={() => void onOpen(entry)}
              >
                <Picture name={pictureOf(entry)} width={24} />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                <span className="text-sm text-brown group-focus-within:invisible group-hover:invisible">
                  {isDirectory(entry) || isLink(entry) ? '' : formatBytes(entry.size)}
                </span>
              </button>
              {more}
            </li>
          )
        }
        return (
          <li
            key={entry.name}
            className={`flex items-center border-b-2 border-sand/40 [contain-intrinsic-size:auto_60px] [content-visibility:auto] ${entry.name === busy ? 'opacity-50' : ''}`}
          >
            <button
              type="button"
              className="row flex min-h-[58px] min-w-0 flex-1 items-center gap-3 pl-3.5 text-left"
              onClick={() => void onOpen(entry)}
            >
              <Picture name={pictureOf(entry)} width={34} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[17px] leading-tight font-extrabold">
                  {entry.name}
                </span>
                <span className="block truncate text-[14.5px] text-brown">{describe(entry)}</span>
              </span>
            </button>
            {more}
          </li>
        )
      })}
    </ul>
  )
})
