import { create } from 'zustand'
import type { SessionStatus } from '@tapssh/shared'
import {
  clearPersistedSession,
  forgetSession,
  writePersistedSession,
  type PersistedSession,
} from '../lib/session-storage'

interface SessionState {
  sessionId: string | null
  status: SessionStatus | 'idle' | 'reattaching'
  serverLabel: string | null
  /** `user@host:port`. Unsaved edits are kept per server. */
  target: string | null
  /** True once the login succeeded, and still true after the session ended. */
  loggedIn: boolean
  /** Why the session ended, in the worker's words. */
  closedReason: string | null
  startSession: (id: string, label: string, target: string) => void
  /** Go back to a session that is already running. */
  resumeSession: (session: PersistedSession) => void
  setStatus: (status: SessionStatus, reason?: string | null) => void
  clear: () => void
}

const NO_SESSION = {
  sessionId: null,
  status: 'idle',
  serverLabel: null,
  target: null,
  loggedIn: false,
  closedReason: null,
} as const

export const useSessionStore = create<SessionState>((set, get) => ({
  ...NO_SESSION,
  startSession: (sessionId, serverLabel, target) => {
    writePersistedSession({
      sessionId,
      serverLabel,
      target,
      startedAt: new Date().toISOString(),
    })
    set({ ...NO_SESSION, sessionId, serverLabel, target, status: 'connecting' })
  },
  resumeSession: (session) => {
    writePersistedSession(session)
    const { sessionId, serverLabel, target } = session
    set({ ...NO_SESSION, sessionId, serverLabel, target, status: 'reattaching' })
  },
  setStatus: (status, reason = null) => {
    const { sessionId, loggedIn } = get()
    if (status === 'closed') {
      clearPersistedSession()
      if (sessionId) forgetSession(sessionId)
    }
    set({ status, loggedIn: loggedIn || status === 'ready', closedReason: reason })
  },
  clear: () => {
    clearPersistedSession()
    set(NO_SESSION)
  },
}))
