/** What the worker can be asked about a session. */

import type {
  CreateSessionError,
  CreateSessionRequest,
  CreateSessionResponse,
  SessionState,
  SessionStatus,
} from '@tapssh/shared'
import { discard, load, save } from './storage'

const PAGE_KEY = 'tapssh.page.v1'

/**
 * Tells the worker which page is connecting, so that it can drop a connection
 * that this page lost without either side noticing. A refresh keeps the id. A
 * duplicated tab must not get it, or the two would throw each other out, so it
 * is only in sessionStorage while the page is away.
 */
const pageId = load<string>('session', PAGE_KEY) ?? crypto.randomUUID()
discard('session', PAGE_KEY)
window.addEventListener('pagehide', () => save('session', PAGE_KEY, pageId))
window.addEventListener('pageshow', () => discard('session', PAGE_KEY))

export function sessionSocketUrl(sessionId: string, query: Record<string, string>): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const params = new URLSearchParams({ ...query, page: pageId })
  return `${proto}//${location.host}/ws/session/${sessionId}?${params}`
}

/** Resolves to the id of the session. Throws the worker's words when it refuses. */
export async function createSession(request: CreateSessionRequest): Promise<string> {
  const resp = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  })
  const answer = (await resp.json().catch(() => null)) as
    | CreateSessionResponse
    | CreateSessionError
    | null
  if (!answer?.ok) throw new Error(answer?.error ?? `HTTP ${resp.status}`)
  return answer.sessionId
}

export type SessionProbe =
  | { state: 'alive'; status: SessionStatus }
  | { state: 'gone'; reason: string | null }
  /** Offline or a hiccup. Says nothing about the session itself. */
  | { state: 'unreachable' }

export async function probeSession(sessionId: string): Promise<SessionProbe> {
  try {
    const resp = await fetch(`/api/sessions/${sessionId}/state`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    })
    if (isHiccup(resp)) return { state: 'unreachable' }
    // Fails if the connection broke in the middle, or if it isn't the worker's answer.
    const session = (await resp.json()) as SessionState
    if (resp.ok) return { state: 'alive', status: session.status }
    return { state: 'gone', reason: session.closedReason ?? null }
  } catch {
    return { state: 'unreachable' }
  }
}

/** Resolves to false if the worker could not be reached. The session goes on then. */
export async function disconnectSession(sessionId: string): Promise<boolean> {
  try {
    const resp = await fetch(`/api/sessions/${sessionId}/disconnect`, {
      method: 'POST',
      keepalive: true,
      signal: AbortSignal.timeout(8_000),
    })
    return !isHiccup(resp)
  } catch {
    return false
  }
}

/** An answer that says nothing about the session. */
function isHiccup({ status }: Response): boolean {
  return status >= 500 || status === 429
}
