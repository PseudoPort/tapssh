import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { readPersistedSession } from './lib/session-storage'
import { recoverFromStaleBuild } from './lib/stale-build'
import { useSessionStore } from './store/session'
import { useUIStore } from './store/ui'
import './index.css'

window.addEventListener('error', (ev) => {
  if (recoverFromStaleBuild(ev.error ?? ev.message)) ev.preventDefault()
})
window.addEventListener('unhandledrejection', (ev) => {
  if (recoverFromStaleBuild(ev.reason)) ev.preventDefault()
})

// After a refresh, go back to the session this tab was showing. The Terminal
// screen finds out whether it is still there, and says so if it isn't.
const session = readPersistedSession()
if (session) {
  useSessionStore.getState().resumeSession(session)
  useUIStore.getState().setScreen('terminal')
}

const root = document.getElementById('root')
if (!root) throw new Error('root element missing')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
