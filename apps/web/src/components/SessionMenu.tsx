import { formatStart } from '../lib/format'
import type { StoredSession } from '../store/running'
import { useSessionStore } from '../store/session'
import { useTerminalStore } from '../store/terminal'
import { FONT_MAX, FONT_MIN, useUIStore } from '../store/ui'
import { Button, MenuRow } from './Button'
import { Stepper } from './Field'
import { Icon } from './Icon'
import { Sheet } from './Layer'
import { BuildingPicture } from './Picture'
import { continueSession, useServerLists } from './ServerLists'
import { end } from './ServerMenu'

/** Other sessions to go to, and what can be done with this one. */
export function SessionMenu({
  session,
  name,
  onClose,
}: {
  session: StoredSession
  name: string
  onClose: () => void
}) {
  const running = useServerLists()?.running ?? []
  const ended = useSessionStore((s) => s.ended !== null)
  const setSelecting = useTerminalStore((s) => s.setSelecting)
  const { terminalFontSize, choose, showHome } = useUIStore()
  const then = (action: () => void) => () => {
    onClose()
    action()
  }
  return (
    <Sheet title="Sessions" onClose={onClose}>
      <ul className="space-y-2">
        {running.map((other) => {
          const here = other.session.sessionId === session.sessionId
          return (
            <li key={other.session.sessionId}>
              <button
                type="button"
                className={`flex min-h-[68px] w-full items-center gap-3 px-4 pb-1.5 text-left ${here ? 'board-lit' : 'board'}`}
                aria-current={here ? 'true' : undefined}
                onClick={then(() => continueSession(other.session))}
              >
                <BuildingPicture building={other.server?.building} lit width={42} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-fun text-lg leading-tight font-normal">
                    {other.name}
                  </span>
                  <span className={`block text-[14.5px] ${here ? 'text-leaf' : 'text-brown'}`}>
                    since {formatStart(other.session.startedAt)}
                    {here && ', you are here'}
                  </span>
                </span>
                <Icon name={here ? 'check' : 'next'} size={20} weight={3.4} />
              </button>
            </li>
          )
        })}
      </ul>
      <Button icon="plus" className="mt-2.5 w-full" onClick={then(showHome)}>
        Open another server
      </Button>
      <div className="mt-2">
        <div className="flex min-h-[62px] items-center gap-3.5 px-2 text-[17px] font-extrabold">
          <Icon name="size" size={23} />
          <span className="flex-1">Text size</span>
          <Stepper
            what="text"
            value={terminalFontSize}
            min={FONT_MIN}
            max={FONT_MAX}
            onChange={(size) => choose('terminalFontSize', size)}
          />
        </div>
        <MenuRow icon="select" className="stitch" onClick={then(() => setSelecting(true))}>
          Select and copy text
        </MenuRow>
        {!ended && (
          <MenuRow
            icon="power"
            danger
            sub="Stops everything running here"
            onClick={then(async () => {
              if (await end(session, name)) showHome()
            })}
          >
            Disconnect
          </MenuRow>
        )}
      </div>
    </Sheet>
  )
}
