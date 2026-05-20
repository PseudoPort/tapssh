import { useEffect, useState } from 'react'
import { ConnectScreen } from '../screens/ConnectScreen'
import { TerminalScreen } from '../screens/TerminalScreen'
import { FilesScreen } from '../screens/FilesScreen'
import { SettingsScreen } from '../screens/SettingsScreen'
import { BottomNav } from '../components/BottomNav'
import { useUIStore, useViewportSync } from '../store/ui'
import { useSessionStore } from '../store/session'
import { initDb } from '../lib/db'
import {
  clearPersistedSession,
  probeSession,
  readPersistedSession,
} from '../lib/session-storage'

export function App() {
  const screen = useUIStore((s) => s.screen)
  const setScreen = useUIStore((s) => s.setScreen)
  const keyboardOpen = useUIStore((s) => s.keyboardOpen)
  const hydrateSession = useSessionStore((s) => s.hydrate)
  const [bootChecked, setBootChecked] = useState(false)

  useViewportSync()

  useEffect(() => {
    initDb().catch((err) => console.error('db init failed', err))
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const persisted = readPersistedSession()
      if (!persisted) {
        setBootChecked(true)
        return
      }
      const state = await probeSession(persisted.sessionId)
      if (cancelled) return
      if (!state) {
        // Session expired or worker unreachable — drop the stale id and stay
        // on Connect so the user can re-enter credentials.
        clearPersistedSession()
        setBootChecked(true)
        return
      }
      hydrateSession(persisted.sessionId, persisted.serverLabel)
      setScreen('terminal')
      setBootChecked(true)
    })()
    return () => {
      cancelled = true
    }
  }, [hydrateSession, setScreen])

  if (!bootChecked) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-950 text-sm text-slate-400">
        <span>Restoring session…</span>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <main className="flex-1 overflow-hidden">
        {screen === 'connect' && <ConnectScreen />}
        {screen === 'terminal' && <TerminalScreen />}
        {screen === 'files' && <FilesScreen />}
        {screen === 'settings' && <SettingsScreen />}
      </main>
      {/*
       * Bottom nav hides while the on-screen keyboard is up so the helper
       * bar (rendered inside TerminalScreen) can sit directly above the
       * keyboard, matching native mobile terminal apps. Tab switching is
       * still possible by closing the keyboard.
       */}
      {!keyboardOpen && <BottomNav />}
    </div>
  )
}
