/**
 * Which SSH sessions this browser can get back to.
 *
 * sessionStorage holds the one this tab shows, so that a refresh reattaches to
 * it. localStorage holds every session started here that hasn't ended, so that
 * the Connect screen can offer them again after the tab was closed.
 *
 * A session id is all it takes to attach, so ids are removed as soon as their
 * session ends.
 */

import { SESSION_GRACE_MS } from '@tapssh/shared'
import type { SessionState } from '@tapssh/shared'

const TAB_KEY = 'tapssh.session.v1'
const PAGE_KEY = 'tapssh.page.v1'
const RUNNING_KEY = 'tapssh.running.v1'

/**
 * Tells the worker which page is connecting, so that it can drop a connection
 * that this page lost without either side noticing. A refresh keeps the id. A
 * duplicated tab must not get it, or the two would throw each other out, so it
 * is only in sessionStorage while the page is away.
 */
const pageId = read<string>(() => sessionStorage, PAGE_KEY) ?? crypto.randomUUID()
remove(() => sessionStorage, PAGE_KEY)
window.addEventListener('pagehide', () => write(() => sessionStorage, PAGE_KEY, pageId))
window.addEventListener('pageshow', () => remove(() => sessionStorage, PAGE_KEY))

export interface PersistedSession {
  sessionId: string
  serverLabel: string
  /** `user@host:port` */
  target: string
  /** ISO timestamp. */
  startedAt: string
}

export function readPersistedSession(): PersistedSession | null {
  const session = read<PersistedSession>(() => sessionStorage, TAB_KEY)
  return session?.sessionId && session.serverLabel ? session : null
}

export function writePersistedSession(value: PersistedSession): void {
  write(() => sessionStorage, TAB_KEY, value)
  const others = readRunning().filter((s) => s.sessionId !== value.sessionId)
  write(() => localStorage, RUNNING_KEY, [value, ...others])
}

export function clearPersistedSession(): void {
  remove(() => sessionStorage, TAB_KEY)
}

/** Drop a session that has ended. */
export function forgetSession(sessionId: string): void {
  write(
    () => localStorage,
    RUNNING_KEY,
    readRunning().filter((s) => s.sessionId !== sessionId),
  )
}

/** Sessions started in this browser that the worker still holds. */
export async function findRunningSessions(): Promise<PersistedSession[]> {
  const checked = await Promise.all(
    readRunning().map(async (session) => {
      const { state } = await probeSession(session.sessionId)
      if (state === 'gone') forgetSession(session.sessionId)
      return state === 'alive' ? session : null
    }),
  )
  return checked.filter((s) => s !== null)
}

/** How long a session goes on when nobody is attached to it. */
export const GRACE_PERIOD = `${SESSION_GRACE_MS / 3_600_000} hours`

export const STILL_RUNNING =
  'TapSSH could not be reached, so the session is still running. Check your network and try again.'

/** Resolves to false if the worker could not be reached. The session goes on then. */
export async function endSession(sessionId: string): Promise<boolean> {
  try {
    const resp = await fetch(`/api/sessions/${sessionId}/disconnect`, {
      method: 'POST',
      keepalive: true,
      signal: AbortSignal.timeout(8_000),
    })
    if (isHiccup(resp)) return false
  } catch {
    return false
  }
  forgetSession(sessionId)
  return true
}

/** Forgets every session in any case. Resolves to false if one of them goes on. */
export async function endAllSessions(): Promise<boolean> {
  const sessions = readRunning()
  remove(() => localStorage, RUNNING_KEY)
  const ended = await Promise.all(sessions.map((s) => endSession(s.sessionId)))
  return ended.every(Boolean)
}

export type SessionProbe =
  | { state: 'alive' }
  | { state: 'gone'; reason: string | null }
  /** Offline or a hiccup. Says nothing about the session itself. */
  | { state: 'unreachable' }

export async function probeSession(sessionId: string): Promise<SessionProbe> {
  try {
    const resp = await fetch(`/api/sessions/${sessionId}/state`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    })
    if (resp.ok) return { state: 'alive' }
    if (isHiccup(resp)) return { state: 'unreachable' }
    const state = (await resp.json().catch(() => null)) as SessionState | null
    return { state: 'gone', reason: state?.closedReason ?? null }
  } catch {
    return { state: 'unreachable' }
  }
}

/** An answer that says nothing about the session. */
function isHiccup({ status }: Response): boolean {
  return status >= 500 || status === 429
}

/** Turn the worker's reason into the second half of "Session ended: …". */
export function describeEnd(reason: string | null): string {
  switch (reason) {
    case 'grace-expired':
      return `nobody was attached to it for ${GRACE_PERIOD}.`
    case 'shell-closed':
      return 'the shell exited.'
    case 'ssh-end':
    case 'ssh-close':
      return 'the server closed the connection.'
    case 'host-rejected':
      return 'you rejected the host key.'
    case 'client-disconnect':
      return 'it was disconnected.'
    case null:
    case 'session expired':
      return 'it ran out of time, or TapSSH was updated.'
    default:
      return reason.replace(/^[a-z-]+: /, '').replace(/\.?$/, '.')
  }
}

export function sessionSocketUrl(sessionId: string, query: Record<string, string>): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const params = new URLSearchParams({ ...query, page: pageId })
  return `${proto}//${location.host}/ws/session/${sessionId}?${params}`
}

function readRunning(): PersistedSession[] {
  const sessions = read<PersistedSession[]>(() => localStorage, RUNNING_KEY)
  return Array.isArray(sessions) ? sessions : []
}

function read<T>(storage: () => Storage, key: string): T | null {
  try {
    return JSON.parse(storage().getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

function write(storage: () => Storage, key: string, value: unknown): void {
  try {
    storage().setItem(key, JSON.stringify(value))
  } catch {
    /* private mode / storage full — ignore */
  }
}

function remove(storage: () => Storage, key: string): void {
  try {
    storage().removeItem(key)
  } catch {
    /* unavailable, so there is nothing in it either */
  }
}
