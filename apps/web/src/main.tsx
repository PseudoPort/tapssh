import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { tidyServers } from './lib/db'
import { recoverFromStaleBuild } from './lib/stale-build'
import { resumeLogin } from './store/login'
import { readTabSession, useSessionStore } from './store/session'
import { useUIStore } from './store/ui'
import './index.css'

window.addEventListener('error', (ev) => {
  if (recoverFromStaleBuild(ev.error ?? ev.message)) ev.preventDefault()
})
window.addEventListener('unhandledrejection', (ev) => {
  if (recoverFromStaleBuild(ev.reason)) ev.preventDefault()
})

tidyServers().catch((err) => console.error('could not tidy the list of servers', err))

// After a refresh, go back to the session this tab was showing. The terminal
// finds out whether it is still there, and says so if it isn't.
const session = readTabSession()
if (session) {
  useSessionStore.getState().show(session)
  useUIStore.getState().showWorkspace()
}
resumeLogin()

const root = document.getElementById('root')
if (!root) throw new Error('root element missing')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
