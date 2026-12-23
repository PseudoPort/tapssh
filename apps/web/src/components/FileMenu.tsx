import { useState } from 'react'
import type { SftpEntry } from '@tapssh/shared'
import { copyText } from '../lib/clipboard'
import { describe, isDirectory, pictureOf, quoteForShell } from '../lib/entries'
import { useTerminalStore } from '../store/terminal'
import { useUIStore } from '../store/ui'
import { Button, MenuRow } from './Button'
import { Sheet } from './Layer'
import { Picture } from './Picture'

/** What can be done with a file or a folder. */
export function FileMenu({
  entry,
  path,
  anchor,
  transferring,
  onOpen,
  onDownload,
  onRename,
  onDelete,
  onClose,
}: {
  entry: SftpEntry
  path: string
  anchor: DOMRect
  /** One upload or download at a time. */
  transferring: boolean
  onOpen: () => void
  onDownload: () => void
  onRename: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const [deleting, setDeleting] = useState(false)
  const terminal = useTerminalStore((s) => s.terminal)
  const directory = isDirectory(entry)
  const then = (action: () => void) => () => {
    onClose()
    action()
  }

  function putInTerminal() {
    const { setTab, panes, choose } = useUIStore.getState()
    setTab('terminal')
    if (!panes.terminal) choose('panes', { ...panes, terminal: true })
    void terminal?.input.paste(`${quoteForShell(path)} `)
  }

  return (
    <Sheet
      title={entry.name}
      sub={describe(entry)}
      picture={<Picture name={pictureOf(entry)} width={40} />}
      anchor={anchor}
      onClose={onClose}
    >
      <MenuRow icon={directory ? 'folder' : 'pencil'} onClick={then(onOpen)}>
        {directory ? 'Open the folder' : 'Open in the editor'}
      </MenuRow>
      {!directory && (
        <MenuRow icon="download" disabled={transferring} onClick={then(onDownload)}>
          Download
        </MenuRow>
      )}
      <MenuRow icon="size" onClick={then(onRename)}>
        Rename
      </MenuRow>
      <MenuRow icon="copy" onClick={then(() => void copyText(path))}>
        Copy path
      </MenuRow>
      <MenuRow icon="terminal" disabled={!terminal} onClick={then(putInTerminal)}>
        Put path in the terminal
      </MenuRow>
      {deleting ? (
        <div className="stitched flex items-center gap-2 pt-3">
          <p className="min-w-0 flex-1 pl-2 text-[17px] leading-tight font-extrabold text-rust">
            Delete {directory ? 'folder' : 'file'}?
            {directory && (
              <span className="block text-sm font-bold text-brown">It has to be empty</span>
            )}
          </p>
          <Button tone="coral" className="px-4" onClick={then(onDelete)}>
            Delete
          </Button>
          <Button className="px-4" onClick={onClose}>
            Keep
          </Button>
        </div>
      ) : (
        <MenuRow icon="trash" danger onClick={() => setDeleting(true)}>
          Delete
        </MenuRow>
      )}
    </Sheet>
  )
}
