/**
 * Calls back when someone looks at the page again, or when the network returns
 * while they do. A connection may have died without a word before that. Returns
 * a function that stops listening.
 */
export function onWake(callback: () => void): () => void {
  const wake = () => {
    if (document.visibilityState === 'visible') callback()
  }
  const listening = new AbortController()
  const { signal } = listening
  window.addEventListener('online', wake, { signal })
  document.addEventListener('visibilitychange', wake, { signal })
  return () => listening.abort()
}
