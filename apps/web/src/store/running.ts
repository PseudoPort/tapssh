/**
 * Sessions that were started in this browser and haven't ended, so that they
 * can be offered again after their tab was closed.
 *
 * A session id is all it takes to attach, so ids are removed as soon as their
 * session ends.
 */

import { create } from 'zustand'
import { SESSION_GRACE_MS } from '@tapssh/shared'
import type { Login } from '../lib/db'
import { disconnectSession, probeSession } from '../lib/session-api'
import { discard, load, save } from '../lib/storage'

const RUNNING_KEY = 'tapssh.running.v1'

/** How long a session goes on when nobody is attached to it. */
export const GRACE_PERIOD = `${SESSION_GRACE_MS / 3_600_000} hours`

export interface StoredSession {
  sessionId: string
  /** The name that the server had when the session began. */
  serverLabel: string
  /** `user@host:port` */
  target: string
  /** ISO timestamp. */
  startedAt: string
  /** To sign in again after it ended. Missing if an earlier version of the app started it. */
  login?: Login
  /** Set until the login has succeeded. */
  signingIn?: true
}

export const useRunningStore = create<{ sessions: StoredSession[] }>(() => ({
  sessions: read(),
}))

// Another tab may start or end one.
window.addEventListener('storage', (ev) => {
  if (ev.key === RUNNING_KEY || ev.key === null) useRunningStore.setState({ sessions: read() })
})

export function rememberSession(session: StoredSession): void {
  write([session, ...read().filter((s) => s.sessionId !== session.sessionId)])
}

export function forgetSession(sessionId: string): void {
  write(read().filter((s) => s.sessionId !== sessionId))
}

/** Asks the worker which of them are still there, and forgets the others. */
export async function checkRunningSessions(): Promise<void> {
  await Promise.all(
    read().map(async (session) => {
      const probe = await probeSession(session.sessionId)
      if (probe.state === 'gone') forgetSession(session.sessionId)
      // Nobody was there to see its login succeed.
      if (session.signingIn && probe.state === 'alive' && probe.status === 'ready') {
        const { signingIn, ...opened } = session
        rememberSession(opened)
      }
    }),
  )
}

/** Resolves to false if the worker could not be reached. The session goes on then. */
export async function endSession(sessionId: string): Promise<boolean> {
  const ended = await disconnectSession(sessionId)
  if (ended) forgetSession(sessionId)
  return ended
}

/** Forgets every session in any case. Resolves to false if one of them goes on. */
export async function endAllSessions(): Promise<boolean> {
  const sessions = read()
  discard('local', RUNNING_KEY)
  useRunningStore.setState({ sessions: [] })
  const ended = await Promise.all(sessions.map((s) => disconnectSession(s.sessionId)))
  return ended.every(Boolean)
}

function read(): StoredSession[] {
  const sessions = load<StoredSession[]>('local', RUNNING_KEY)
  return Array.isArray(sessions) ? sessions : []
}

function write(sessions: StoredSession[]): void {
  save('local', RUNNING_KEY, sessions)
  useRunningStore.setState({ sessions })
}
