import { useUIStore, type Screen } from '../store/ui'
import { useSessionStore } from '../store/session'

const tabs: { id: Screen; label: string }[] = [
  { id: 'connect', label: 'Connect' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'files', label: 'Files' },
  { id: 'settings', label: 'Settings' },
]

export function BottomNav() {
  const screen = useUIStore((s) => s.screen)
  const setScreen = useUIStore((s) => s.setScreen)
  const sessionId = useSessionStore((s) => s.sessionId)
  const status = useSessionStore((s) => s.status)
  const hasSession = sessionId !== null && status !== 'closed' && status !== 'idle'

  return (
    <nav className="safe-bottom border-t border-[var(--tap-border)] bg-[var(--tap-bg-elev)]">
      <div className="grid grid-cols-4">
        {tabs.map((tab) => {
          const disabled =
            (tab.id === 'terminal' || tab.id === 'files') && !hasSession
          const active = tab.id === screen
          return (
            <button
              key={tab.id}
              disabled={disabled}
              onClick={() => setScreen(tab.id)}
              className={[
                'h-14 text-sm font-medium tracking-wide',
                active ? 'text-[var(--tap-accent)]' : 'text-[var(--tap-text-mute)]',
                disabled ? 'opacity-40' : '',
              ].join(' ')}
            >
              {tab.label}
            </button>
          )
        })}
      </div>
    </nav>
  )
}
