import { create } from 'zustand'
import { discard, load, save } from '../lib/storage'
import { forgetSession, rememberSession, type StoredSession } from './running'

/** The session that this tab shows, so that a refresh gets back to it. */
const TAB_KEY = 'tapssh.session.v1'

interface SessionState {
  session: StoredSession | null
  /** Set once it is over. What the terminal shows stays until someone leaves. */
  ended: {
    /** In the worker's words. */
    reason: string | null
    /** null if we weren't there, and heard of it later. */
    at: Date | null
  } | null
  /** Shows a session that was just started, or one that has been running for a while. */
  show: (session: StoredSession) => void
  end: (reason: string | null, at: Date | null) => void
  clear: () => void
}

export const useSessionStore = create<SessionState>((set, get) => ({
  session: null,
  ended: null,
  show: (session) => {
    save('session', TAB_KEY, session)
    rememberSession(session)
    set({ session, ended: null })
  },
  end: (reason, at) => {
    const { session } = get()
    if (!session) return
    discard('session', TAB_KEY)
    forgetSession(session.sessionId)
    set({ ended: { reason, at } })
  },
  clear: () => {
    discard('session', TAB_KEY)
    set({ session: null, ended: null })
  },
}))

/** The session that this tab showed before a refresh. */
export function readTabSession(): StoredSession | null {
  const session = load<StoredSession>('session', TAB_KEY)
  return session?.sessionId && session.serverLabel ? session : null
}
