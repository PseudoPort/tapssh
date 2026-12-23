import { useState } from 'react'
import { formatAddress } from '../lib/address'
import { nameOf, targetOf, useServers, type Server } from '../lib/db'
import { formatStart } from '../lib/format'
import { askToSignIn } from '../store/login'
import { useRunningStore, type StoredSession } from '../store/running'
import { useSessionStore } from '../store/session'
import { useUIStore } from '../store/ui'
import { IconButton } from './Button'
import { Icon } from './Icon'
import { BuildingPicture } from './Picture'
import { ServerMenu } from './ServerMenu'

export interface Running {
  session: StoredSession
  /** Missing when it was removed from the list. */
  server?: Server
  /** What the server is called now. */
  name: string
}

/** The sessions that are running, and the servers without one. null while they are looked up. */
export function useServerLists(): { running: Running[]; others: Server[] } | null {
  const servers = useServers()
  const sessions = useRunningStore((s) => s.sessions)
  if (!servers) return null
  const running = sessions
    .filter((session) => !session.signingIn)
    .map((session) => {
      const server = servers.find((server) => targetOf(server) === session.target)
      return { session, server, name: server ? nameOf(server) : session.serverLabel }
    })
  const others = servers.filter((server) => !running.some((r) => r.server === server))
  return { running, others }
}

export function continueSession(session: StoredSession): void {
  const { session: shown, show } = useSessionStore.getState()
  if (session.sessionId !== shown?.sessionId) show(session)
  useUIStore.getState().showWorkspace()
}

/** Everything that can be opened, one tap away. */
export function ServerLists({
  running,
  others,
  search = '',
  narrow = false,
}: {
  running: Running[]
  others: Server[]
  search?: string
  /** Beside the work, on a large screen. */
  narrow?: boolean
}) {
  const shownId = useSessionStore((s) => s.session?.sessionId)
  const [menu, setMenu] = useState<
    { name: string; server?: Server; session?: StoredSession; anchor: DOMRect } | undefined
  >()

  const wanted = search.trim().toLowerCase()
  const matches = (...texts: string[]) => texts.some((text) => text.toLowerCase().includes(wanted))
  const runningHere = running.filter(({ name, session }) => matches(name, session.target))
  const othersHere = others.filter((server) => matches(nameOf(server), formatAddress(server)))

  return (
    <>
      {runningHere.length > 0 && (
        <section aria-label="Running now">
          <h2 className="section-label mb-1.5 px-1">Running now</h2>
          <ul className="space-y-2">
            {runningHere.map(({ session, server, name }) => (
              <li
                key={session.sessionId}
                className={`board-lit relative flex items-center ${narrow ? 'min-h-[66px] pb-1 pl-3' : 'min-h-[84px] pb-1.5 pl-4'} ${narrow && session.sessionId === shownId ? 'rounded-[20px] ring-3 ring-gold' : ''}`}
              >
                <BuildingPicture building={server?.building} lit width={narrow ? 40 : 58} />
                <span className={`min-w-0 flex-1 ${narrow ? 'pl-2' : 'px-3'}`}>
                  <span
                    className={`block truncate font-fun font-normal ${narrow ? 'text-[17px]' : 'text-[21px]'} leading-tight`}
                  >
                    {name}
                  </span>
                  <span className="block truncate text-[15px] font-extrabold text-leaf">
                    since {formatStart(session.startedAt)}
                  </span>
                </span>
                {/* The whole card can be tapped. */}
                <button
                  type="button"
                  className={
                    narrow
                      ? 'absolute inset-0 cursor-pointer rounded-[inherit]'
                      : 'button button-yellow min-h-[50px] after:absolute after:inset-0 after:cursor-pointer'
                  }
                  aria-label={`Continue ${name}`}
                  aria-current={narrow && session.sessionId === shownId ? true : undefined}
                  onClick={() => continueSession(session)}
                >
                  {!narrow && 'Continue'}
                </button>
                <IconButton
                  icon="dots"
                  label={`More for ${name}`}
                  className="relative z-10 mr-1"
                  onClick={(ev) =>
                    setMenu({
                      name,
                      server,
                      session,
                      anchor: ev.currentTarget.getBoundingClientRect(),
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      {othersHere.length > 0 && (
        <section aria-label="Servers">
          <h2 className="section-label mb-1.5 px-1">Servers</h2>
          <ul className={`board ${narrow ? 'px-1.5 pt-1 pb-2.5' : 'px-2 pt-1 pb-3'}`}>
            {othersHere.map((server) => (
              <li key={server.id} className="stitched flex items-center">
                <button
                  type="button"
                  className={`row flex min-w-0 flex-1 items-center rounded-2xl text-left ${narrow ? 'min-h-[58px] gap-2 pl-1.5' : 'min-h-[70px] gap-3.5 pl-1.5'}`}
                  onClick={() => askToSignIn(server)}
                >
                  <BuildingPicture building={server.building} width={narrow ? 38 : 52} />
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate font-fun leading-tight font-normal ${narrow ? 'text-[17px]' : 'text-xl'}`}
                    >
                      {nameOf(server)}
                    </span>
                    <span
                      className={`flex items-center gap-1.5 text-brown ${narrow ? 'text-[13.5px]' : 'text-[14.5px]'}`}
                    >
                      {!narrow && (
                        <Icon name={server.authMethod === 'password' ? 'lock' : 'key'} size={14} />
                      )}
                      <span className="truncate">{formatAddress(server)}</span>
                    </span>
                  </span>
                </button>
                <IconButton
                  icon="dots"
                  label={`More for ${nameOf(server)}`}
                  className={narrow ? 'min-w-9' : ''}
                  onClick={(ev) =>
                    setMenu({
                      name: nameOf(server),
                      server,
                      anchor: ev.currentTarget.getBoundingClientRect(),
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      {wanted && runningHere.length + othersHere.length === 0 && (
        <p className="board px-5 pt-4 pb-6">No server here is called “{search.trim()}”.</p>
      )}
      {menu && <ServerMenu {...menu} onClose={() => setMenu(undefined)} />}
    </>
  )
}
