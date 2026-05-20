/**
 * Persist the active SSH session id + label in sessionStorage so a tab refresh
 * can reattach to the live Durable Object before its grace period expires.
 *
 * sessionStorage is intentional:
 *   - per-tab — refresh keeps it, closing the tab discards it
 *   - the DO grace timer (default 60s) will kill the SSH connection if the
 *     tab actually closes, so there's no point trying to keep it across tabs
 *   - no cross-origin / cross-tab leakage of session ids
 */

const KEY = 'tapssh.session.v1'

export interface PersistedSession {
  sessionId: string
  serverLabel: string
  /** ISO timestamp — used to drop stale entries that are obviously past grace. */
  startedAt: string
}

export function readPersistedSession(): PersistedSession | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PersistedSession
    if (!parsed?.sessionId || !parsed?.serverLabel) return null
    return parsed
  } catch {
    return null
  }
}

export function writePersistedSession(value: PersistedSession): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(value))
  } catch {
    /* private mode / storage full — ignore */
  }
}

export function clearPersistedSession(): void {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    /* ignore */
  }
}

/**
 * Probe the worker for current state of a sessionId.
 * Returns null if the session is gone (404/410/network-error) or unusable.
 */
export async function probeSession(
  sessionId: string,
): Promise<{ status: string; sockets: number; outputLogFrames: number } | null> {
  try {
    const resp = await fetch(`/api/sessions/${sessionId}/state`)
    if (!resp.ok) return null
    const data = (await resp.json()) as {
      status?: string
      sockets?: number
      outputLogFrames?: number
    }
    if (!data?.status || data.status === 'closed') return null
    return {
      status: data.status,
      sockets: data.sockets ?? 0,
      outputLogFrames: data.outputLogFrames ?? 0,
    }
  } catch {
    return null
  }
}
