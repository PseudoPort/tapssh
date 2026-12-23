import { formatAddress } from '../lib/address'
import { db, nameOf, targetOf, type Server } from '../lib/db'
import { formatStart } from '../lib/format'
import { describeUnsaved } from '../store/drafts'
import { askToSignIn } from '../store/login'
import { ask, during, note, tell } from '../store/questions'
import { endSession, GRACE_PERIOD, type StoredSession } from '../store/running'
import { useSessionStore } from '../store/session'
import { useUIStore } from '../store/ui'
import { Button, MenuRow } from './Button'
import { Sheet } from './Layer'
import { BuildingPicture } from './Picture'

/** What can be done with a server, or with a session that is running there. */
export function ServerMenu({
  name,
  server,
  session,
  anchor,
  onClose,
}: {
  name: string
  /** Missing for a session whose server was removed from the list. */
  server?: Server
  session?: StoredSession
  anchor?: DOMRect
  onClose: () => void
}) {
  const openPage = useUIStore((s) => s.openPage)
  const then = (action: () => void) => () => {
    onClose()
    action()
  }
  const address = server ? formatAddress(server) : session!.target
  return (
    <Sheet
      title={name}
      sub={session ? `${address}, running since ${formatStart(session.startedAt)}` : address}
      picture={<BuildingPicture building={server?.building} lit={!!session} />}
      anchor={anchor}
      onClose={onClose}
    >
      {server && (
        <>
          <MenuRow icon={session ? 'plus' : 'terminal'} onClick={then(() => askToSignIn(server))}>
            {session ? 'Open a second session' : 'Connect'}
          </MenuRow>
          <MenuRow icon="pencil" onClick={then(() => openPage({ name: 'change-server', server }))}>
            Change name or address
          </MenuRow>
        </>
      )}
      {session && (
        <MenuRow
          icon="power"
          danger
          sub="Stops everything running in it"
          onClick={then(() => void end(session, name))}
        >
          End this session
        </MenuRow>
      )}
      {server && (
        <MenuRow icon="trash" danger onClick={then(() => void remove(server))}>
          Remove from the list
        </MenuRow>
      )}
      <Button className="mt-4 w-full" onClick={onClose}>
        Close
      </Button>
    </Sheet>
  )
}

/** Asks first. Resolves to true if the session is over. */
export async function end(session: StoredSession, name: string): Promise<boolean> {
  const sure = await ask({
    title: `End the session on ${name}?`,
    text: ['This stops everything running in it.', describeUnsaved(session.target)]
      .join(' ')
      .trim(),
    yes: 'End session',
    danger: true,
  })
  if (!sure) return false
  const ended = await during(`Ending the session on ${name}…`, endSession(session.sessionId))
  if (!ended) {
    void tell(
      'The session is still running',
      `TapSSH could not be reached. Check your network, then try again. By itself it ends after ${GRACE_PERIOD}.`,
    )
    return false
  }
  const shown = useSessionStore.getState()
  if (shown.session?.sessionId === session.sessionId) shown.clear()
  return true
}

async function remove(server: Server): Promise<void> {
  const name = nameOf(server)
  const sure = await ask({
    title: `Remove ${name} from the list?`,
    text: `${targetOf(server)} will no longer be saved in this browser. The server itself stays as it is.`,
    yes: 'Remove',
    danger: true,
  })
  if (!sure) return
  await db.profiles.delete(server.id)
  note(`${name} removed`)
}
