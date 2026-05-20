import { create } from 'zustand'
import type { SessionStatus } from '@tapssh/shared'
import {
  clearPersistedSession,
  writePersistedSession,
} from '../lib/session-storage'

interface SessionState {
  sessionId: string | null
  status: SessionStatus | 'idle' | 'reattaching'
  serverLabel: string | null
  /** Number of buffered frames replayed by the worker on reattach (UI hint). */
  resumedFrames: number | null
  /**
   * Last directory the Files screen successfully loaded for the current
   * session. Persists across tab switches so users don't get bounced back to
   * `/` every time they leave and return to the Files tab.
   */
  lastCwd: string | null
  setSession: (id: string, label: string) => void
  /** Hydrate from sessionStorage on first mount; does not write. */
  hydrate: (id: string, label: string) => void
  setStatus: (s: SessionStatus | 'idle' | 'reattaching') => void
  setResumedFrames: (n: number | null) => void
  setLastCwd: (path: string) => void
  clear: () => void
}

export const useSessionStore = create<SessionState>((set) => ({
  sessionId: null,
  status: 'idle',
  serverLabel: null,
  resumedFrames: null,
  lastCwd: null,
  setSession: (id, label) => {
    writePersistedSession({
      sessionId: id,
      serverLabel: label,
      startedAt: new Date().toISOString(),
    })
    set({
      sessionId: id,
      serverLabel: label,
      status: 'connecting',
      resumedFrames: null,
      lastCwd: null,
    })
  },
  hydrate: (id, label) =>
    set({
      sessionId: id,
      serverLabel: label,
      status: 'reattaching',
      resumedFrames: null,
      lastCwd: null,
    }),
  setStatus: (s) => set({ status: s }),
  setResumedFrames: (n) => set({ resumedFrames: n }),
  setLastCwd: (path) => set({ lastCwd: path }),
  clear: () => {
    clearPersistedSession()
    set({
      sessionId: null,
      status: 'idle',
      serverLabel: null,
      resumedFrames: null,
      lastCwd: null,
    })
  },
}))
