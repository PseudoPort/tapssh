import type { Sorting } from '../lib/entries'
import { breadcrumbs, dirname } from '../lib/path'
import { askText } from '../store/questions'
import { useUIStore } from '../store/ui'
import { MenuRow } from './Button'
import { Icon } from './Icon'
import { Sheet } from './Layer'

interface FolderMenuProps {
  path: string
  home: string | null
  anchor: DOMRect
  onChoose: (path: string) => void
  onClose: () => void
}

/** The folders above this one, and a way to any other. */
export function FolderMenu({ path, home, anchor, onChoose, onClose }: FolderMenuProps) {
  const above = breadcrumbs(dirname(path)).reverse()
  const go = (path: string) => () => {
    onClose()
    onChoose(path)
  }

  async function typePath() {
    onClose()
    const typed = await askText({
      title: 'Go to a folder',
      yes: 'Go',
      input: { label: 'Path', value: '', placeholder: '/var/www' },
    })
    if (!typed) return
    // The server knows no `~`. That is up to a shell.
    onChoose(typed.startsWith('~') && home ? typed.replace('~', home) : typed)
  }

  return (
    <Sheet title="Go to" sub={path} anchor={anchor} onClose={onClose}>
      {home && home !== path && (
        <MenuRow icon="home" sub={home} onClick={go(home)}>
          Home folder
        </MenuRow>
      )}
      {path !== '/' &&
        above
          .filter((folder) => folder.path !== home)
          .map((folder) => (
            <MenuRow key={folder.path} icon="folder" onClick={go(folder.path)}>
              {folder.path}
            </MenuRow>
          ))}
      <MenuRow icon="pencil" onClick={() => void typePath()}>
        Type a path
      </MenuRow>
    </Sheet>
  )
}

const SORTINGS: { value: Sorting; label: string }[] = [
  { value: 'name', label: 'By name' },
  { value: 'newest', label: 'Newest first' },
  { value: 'largest', label: 'Largest first' },
]

export function SortMenu({
  anchor,
  onRefresh,
  onClose,
}: {
  anchor: DOMRect
  onRefresh: () => void
  onClose: () => void
}) {
  const { fileSorting, choose } = useUIStore()
  return (
    <Sheet title="Sort" anchor={anchor} onClose={onClose}>
      {SORTINGS.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          className="row stitched flex min-h-14 w-full items-center gap-3.5 rounded-xl px-2 text-left text-[17px] font-extrabold"
          aria-pressed={value === fileSorting}
          onClick={() => {
            choose('fileSorting', value)
            onClose()
          }}
        >
          <span className="w-[23px]">
            {value === fileSorting && <Icon name="check" size={22} weight={3.6} />}
          </span>
          {label}
        </button>
      ))}
      <MenuRow
        icon="refresh"
        onClick={() => {
          onClose()
          onRefresh()
        }}
      >
        Refresh
      </MenuRow>
    </Sheet>
  )
}
