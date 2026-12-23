import { useState } from 'react'
import { db, targetOf } from '../lib/db'
import { formatTime } from '../lib/format'
import { useLayout } from '../lib/layout'
import { explainEnd } from '../lib/login-problems'
import { readText } from '../lib/terminal-text'
import { askToSignIn } from '../store/login'
import { GRACE_PERIOD, type StoredSession } from '../store/running'
import { useSessionStore } from '../store/session'
import { useTerminalStore } from '../store/terminal'
import { useUIStore } from '../store/ui'
import { Button } from './Button'

/** Below the terminal once its session is over. */
export function EndedPanel({ session }: { session: StoredSession }) {
  const ended = useSessionStore((s) => s.ended)!
  const terminal = useTerminalStore((s) => s.terminal)
  const setSelecting = useTerminalStore((s) => s.setSelecting)
  const desktop = useLayout() === 'desktop'
  const [hasText] = useState(() => !!terminal && readText(terminal.term) !== '')

  const why = explainEnd(ended.reason, GRACE_PERIOD)
  const when = ended.at ? why.replace(/\.$/, ` at ${formatTime(ended.at)}.`) : why

  async function connectAgain() {
    const isTarget = (server: Parameters<typeof targetOf>[0]) => targetOf(server) === session.target
    // The server may have another name by now.
    const login = (await db.profiles.filter(isTarget).first()) ?? session.login
    if (login) askToSignIn(login)
    else leave()
  }

  function leave() {
    useUIStore.getState().showHome()
    useSessionStore.getState().clear()
  }

  return (
    <section
      aria-label="Session ended"
      className="parchment shrink-0 border-t-[3px] border-ink px-5 pt-4 pb-[max(18px,var(--safe-bottom))]"
    >
      <div className="mx-auto max-w-[560px]">
        <h2 className="font-fun text-[23px] leading-tight font-normal">Session ended</h2>
        <p role="status" className="mt-0.5 leading-snug">
          {when}
          {hasText && ' The text above stays until you leave.'}
        </p>
        <div className="mt-3.5 flex flex-wrap gap-2.5">
          <Button tone="yellow" className="grow basis-full" onClick={() => void connectAgain()}>
            Connect again
          </Button>
          {hasText && (
            <Button icon="copy" className="flex-1" onClick={() => setSelecting(true)}>
              Copy text
            </Button>
          )}
          <Button className="flex-1" onClick={leave}>
            {desktop ? 'Close' : 'Servers'}
          </Button>
        </div>
      </div>
    </section>
  )
}
