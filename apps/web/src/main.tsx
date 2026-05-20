import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import './index.css'

// Auto-recover from stale-build chunk loads. When the SPA is open in a tab
// across a deploy, dynamic imports point at hashes that no longer exist.
// Reload once (guarded by sessionStorage) so the user gets the new bundle
// instead of a permanent "Failed to fetch dynamically imported module" toast.
function isChunkLoadError(reason: unknown): boolean {
  const msg =
    (reason as any)?.message ??
    (typeof reason === 'string' ? reason : '') ??
    ''
  return (
    typeof msg === 'string' &&
    (msg.includes('Failed to fetch dynamically imported module') ||
      msg.includes('Importing a module script failed') ||
      msg.includes('error loading dynamically imported module'))
  )
}

function recoverFromStaleBuild(reason: unknown): boolean {
  if (!isChunkLoadError(reason)) return false
  const key = 'tapssh:stale-build-reloaded'
  if (sessionStorage.getItem(key) === '1') return false
  sessionStorage.setItem(key, '1')
  // Hard-reload past HTTP cache so the new index.html + new asset hashes load.
  location.reload()
  return true
}

window.addEventListener('error', (ev) => {
  if (recoverFromStaleBuild(ev.error ?? ev.message)) ev.preventDefault()
})
window.addEventListener('unhandledrejection', (ev) => {
  if (recoverFromStaleBuild(ev.reason)) ev.preventDefault()
})

const root = document.getElementById('root')
if (!root) throw new Error('root element missing')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
