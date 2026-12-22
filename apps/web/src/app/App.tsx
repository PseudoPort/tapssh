import { useState, type ReactNode } from 'react'
import { ConnectScreen } from '../screens/ConnectScreen'
import { TerminalScreen } from '../screens/TerminalScreen'
import { FilesScreen } from '../screens/FilesScreen'
import { SettingsScreen } from '../screens/SettingsScreen'
import { BottomNav } from '../components/BottomNav'
import { useUIStore, useViewportSync } from '../store/ui'
import { useSessionStore } from '../store/session'

export function App() {
  const screen = useUIStore((s) => s.screen)
  const keyboardOpen = useUIStore((s) => s.keyboardOpen)
  const sessionId = useSessionStore((s) => s.sessionId)
  const target = useSessionStore((s) => s.target)

  useViewportSync()

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <main className="relative min-h-0 flex-1 overflow-hidden">
        {screen === 'connect' && <ConnectScreen />}
        {screen === 'settings' && <SettingsScreen />}
        {sessionId && (
          <KeptScreen key={`terminal ${sessionId}`} visible={screen === 'terminal'}>
            <TerminalScreen sessionId={sessionId} />
          </KeptScreen>
        )}
        {sessionId && target && (
          <KeptScreen key={`files ${sessionId}`} visible={screen === 'files'}>
            <FilesScreen sessionId={sessionId} target={target} />
          </KeptScreen>
        )}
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

/**
 * Appears on its first visit, and from then on stays alive with its size while
 * other screens show, so that switching tabs loses neither the scrollback nor
 * an open file.
 */
function KeptScreen({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(visible)
  if (visible && !visited) setVisited(true)
  if (!visited) return null
  return (
    <div className={`absolute inset-0 ${visible ? '' : 'invisible'}`} inert={!visible}>
      {children}
    </div>
  )
}
