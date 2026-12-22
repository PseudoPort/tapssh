/**
 * Auto-recover from stale-build chunk loads. When the SPA is open in a tab
 * across a deploy, dynamic imports point at hashes that no longer exist.
 * Reload so the user gets the new bundle instead of a permanent "Failed to
 * fetch dynamically imported module" message.
 */

import { reloadPage } from '../store/drafts'

const KEY = 'tapssh:stale-build-reloaded-at'

function isChunkLoadError(reason: unknown): boolean {
  const message = (reason as any)?.message ?? reason
  return (
    typeof message === 'string' &&
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
      message,
    )
  )
}

/** Returns true if the page is reloading, so there is nothing left to report. */
export function recoverFromStaleBuild(reason: unknown): boolean {
  // Without a network the reload would only replace the app with an error page.
  if (!isChunkLoadError(reason) || !navigator.onLine) return false
  try {
    // A reload that didn't help must not turn into a loop.
    const last = Number(sessionStorage.getItem(KEY))
    if (Date.now() - last < 60_000) return false
    sessionStorage.setItem(KEY, String(Date.now()))
  } catch {
    return false
  }
  reloadPage()
  return true
}
