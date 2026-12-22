import { useEffect, useRef, useState } from 'react'
import type { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import type { HostKeyFingerprint, KnownHost } from '@tapssh/shared'
import { HostFingerprintDialog } from '../components/HostFingerprintDialog'
import { KeyHelperBar } from '../components/KeyHelperBar'
import { base64ToBytes } from '../lib/base64'
import { checkHostTrust, trustHost, type HostTrustDecision } from '../lib/known-hosts'
import { basename } from '../lib/path'
import { describeEnd, endSession, GRACE_PERIOD, STILL_RUNNING } from '../lib/session-storage'
import { recoverFromStaleBuild } from '../lib/stale-build'
import { TerminalInput } from '../lib/terminal-input'
import { TerminalLink, type LinkState } from '../lib/terminal-link'
import { enableZoom } from '../lib/terminal-zoom'
import { onWake } from '../lib/wake'
import { reloadPage, useDraftsStore } from '../store/drafts'
import { useSessionStore } from '../store/session'
import { useUIStore } from '../store/ui'

interface HostPrompt {
  fingerprint: HostKeyFingerprint
  knownHost: KnownHost | null
  mismatch: boolean
  expiresInMs: number
}

export function TerminalScreen({ sessionId }: { sessionId: string }) {
  const status = useSessionStore((s) => s.status)
  const closedReason = useSessionStore((s) => s.closedReason)
  const serverLabel = useSessionStore((s) => s.serverLabel)
  const target = useSessionStore((s) => s.target)
  const setStatus = useSessionStore((s) => s.setStatus)
  const clearSession = useSessionStore((s) => s.clear)
  const setScreen = useUIStore((s) => s.setScreen)
  const visible = useUIStore((s) => s.screen === 'terminal')
  const fontSize = useUIStore((s) => s.terminalFontSize)

  const hostRef = useRef<HTMLDivElement | null>(null)
  const [terminal, setTerminal] = useState<{
    term: Terminal
    fit: FitAddon
    link: TerminalLink
    input: TerminalInput
  } | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [linkState, setLinkState] = useState<LinkState>('connecting')
  const [reattached, setReattached] = useState(false)
  const [hostPrompt, setHostPrompt] = useState<HostPrompt | null>(null)
  const [disconnecting, setDisconnecting] = useState(false)

  useEffect(() => {
    let cancelled = false
    let close = () => {}

    ;(async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/xterm/css/xterm.css'),
      ])
      if (cancelled || !hostRef.current) return
      const term = new Terminal({
        cursorBlink: true,
        fontFamily: 'ui-monospace, "JetBrains Mono", Menlo, monospace',
        fontSize: useUIStore.getState().terminalFontSize,
        theme: {
          background: '#0b0f17',
          foreground: '#e5e7eb',
          cursor: '#38bdf8',
          black: '#0b0f17',
        },
        allowProposedApi: true,
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(hostRef.current)
      fit.fit()

      const link = new TerminalLink(sessionId, {
        onState: (state) => {
          setLinkState(state)
          if (state === 'open') {
            // Starts the shell the first time, and only tells our size after that.
            link.send({ type: 'shell.start', rows: term.rows, cols: term.cols })
          } else {
            setHostPrompt(null) // Asked again when we are back.
          }
        },
        onMessage: (msg) => {
          switch (msg.type) {
            case 'status':
              setStatus(msg.status)
              if (msg.status !== 'verifying-host') setHostPrompt(null)
              break
            case 'host.fingerprint':
              void askAboutHost(msg.fingerprint, msg.expiresInMs)
              break
            case 'terminal.opened':
              term.focus()
              break
            case 'resumed':
              if (msg.reset) {
                input.replaying = true
                term.write('\x1bc') // Full reset, in order with the output.
              }
              setReattached(true)
              break
            case 'terminal.output': {
              const bytes = base64ToBytes(msg.data)
              term.write(bytes, () => link.drawn(bytes.length))
              break
            }
            case 'terminal.live':
              // The callback runs once everything before it has been drawn.
              term.write('', () => {
                if (input.replaying && term.buffer.active.type === 'alternate') redraw()
                input.replaying = false
              })
              break
            case 'error':
              term.write(`\r\n\x1b[31m[error] ${msg.message}\x1b[0m\r\n`)
              break
            case 'terminal.close':
              term.write(
                `\r\n\x1b[33m[shell closed, exit ${msg.code ?? msg.signal}]\x1b[0m\r\n`,
              )
              break
          }
        },
        onEnd: (reason) => {
          setHostPrompt(null)
          setStatus('closed', reason)
        },
      })
      const input = new TerminalInput(term, link)

      const askAboutHost = async (fingerprint: HostKeyFingerprint, expiresInMs: number) => {
        const decision = await checkHostTrust(fingerprint).catch(
          (): HostTrustDecision => ({ kind: 'unknown' }),
        )
        if (decision.kind === 'match') return link.send({ type: 'host.trust' })
        setHostPrompt({
          fingerprint,
          knownHost: decision.kind === 'mismatch' ? decision.known : null,
          mismatch: decision.kind === 'mismatch',
          expiresInMs,
        })
      }

      const sendSize = () =>
        link.send({ type: 'terminal.resize', rows: term.rows, cols: term.cols })

      // Full-screen programs only send what changes, so the replay can leave
      // holes. A different size makes them draw everything again.
      const redraw = () => {
        link.send({ type: 'terminal.resize', rows: term.rows - 1, cols: term.cols })
        setTimeout(sendSize, 150)
      }

      // The keyboard slides in over many steps, and a pinch takes many too.
      let resizeTimer: ReturnType<typeof setTimeout> | undefined
      term.onResize(() => {
        clearTimeout(resizeTimer)
        resizeTimer = setTimeout(sendSize, 100)
      })

      const stopZoom = enableZoom(hostRef.current)
      // No reconnecting on a timer: only when someone is looking, or asks.
      const stopWaking = onWake(() => link.wake())

      close = () => {
        stopWaking()
        stopZoom()
        clearTimeout(resizeTimer)
        // Only this screen lets go. The session goes on without it.
        link.close()
        term.dispose()
      }
      setTerminal({ term, fit, link, input })
      link.connect()
    })().catch((err) => {
      if (!cancelled && !recoverFromStaleBuild(err)) setBootError(err?.message ?? String(err))
    })

    return () => {
      cancelled = true
      close()
      setTerminal(null)
    }
  }, [sessionId, setStatus])

  // Only while it shows: the keyboard for another screen is no reason to resize the shell.
  useEffect(() => {
    if (!terminal || !visible || !hostRef.current) return
    const { term, fit } = terminal
    term.options.fontSize = fontSize
    // Runs once right away, and again when the keyboard or a rotation changes the space.
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(hostRef.current)
    return () => observer.disconnect()
  }, [terminal, visible, fontSize])

  useEffect(() => {
    if (!reattached) return
    const t = setTimeout(() => setReattached(false), 3500)
    return () => clearTimeout(t)
  }, [reattached])

  function answerHostPrompt(trusted: boolean) {
    if (!hostPrompt) return
    if (trusted) {
      trustHost(hostPrompt.fingerprint).catch((err) =>
        console.error('could not remember the host key', err),
      )
    }
    terminal?.link.send({ type: trusted ? 'host.trust' : 'host.reject' })
    setHostPrompt(null)
  }

  async function disconnect() {
    const { drafts, dropDraft } = useDraftsStore.getState()
    const unsaved = drafts.filter((d) => d.target === target)
    const question =
      unsaved.length > 0
        ? `Disconnect from ${serverLabel} and lose your unsaved changes to ${unsaved.map((d) => basename(d.path)).join(', ')}?`
        : `Disconnect from ${serverLabel}? This stops what is running in the terminal.`
    if (!confirm(question)) return
    setDisconnecting(true)
    const done = await endSession(sessionId)
    setDisconnecting(false)
    if (!done) return alert(STILL_RUNNING)
    for (const { target, path } of unsaved) dropDraft(target, path)
    // Another session may have been opened from the Connect screen meanwhile.
    if (useSessionStore.getState().sessionId !== sessionId) return
    clearSession()
    setScreen('connect')
  }

  const ended = status === 'closed'
  const canType = linkState === 'open' && status === 'ready'

  return (
    <div className="relative flex h-full flex-col">
      <header className="flex items-center justify-between gap-3 border-b border-[var(--tap-border)] bg-[var(--tap-bg-elev)] px-4 py-2 text-sm">
        <span className="truncate font-medium">{serverLabel ?? 'session'}</span>
        <div className="flex shrink-0 items-center gap-3">
          <span className="text-[var(--tap-text-mute)]">
            {ended || linkState === 'open'
              ? status
              : linkState === 'lost'
                ? 'disconnected'
                : 'connecting'}
          </span>
          {!ended && (
            <button
              type="button"
              className="rounded-md border border-[var(--tap-border)] px-3 py-1 text-xs active:bg-slate-800/40 disabled:opacity-50"
              disabled={disconnecting}
              onClick={() => void disconnect()}
            >
              {disconnecting ? 'Disconnecting…' : 'Disconnect'}
            </button>
          )}
        </div>
      </header>
      {bootError && (
        <div className="m-3 rounded-md border border-rose-700 bg-rose-950/40 p-3 text-sm text-rose-200">
          <p className="mb-3">The terminal failed to load: {bootError}</p>
          <button
            type="button"
            className="rounded-md border border-rose-500 bg-rose-900/50 px-3 py-1.5 text-xs font-medium active:bg-rose-800/60"
            onClick={reloadPage}
          >
            Reload
          </button>
        </div>
      )}
      {reattached && (
        <div className="pointer-events-none absolute left-1/2 top-12 z-30 -translate-x-1/2 rounded-full border border-sky-700/60 bg-sky-950/80 px-3 py-1 text-[11px] text-sky-100 shadow-lg backdrop-blur transition-opacity duration-500">
          Reattached
        </div>
      )}
      {linkState === 'lost' && !ended && (
        // On top of the terminal, so that it keeps its size while we are away.
        <div className="absolute inset-x-3 top-14 z-30 rounded-md border border-amber-700/60 bg-amber-950/90 p-3 text-sm text-amber-100">
          <p className="mb-2 font-medium">Disconnected.</p>
          <p className="mb-3 text-xs text-amber-200/80">
            The connection from this device dropped. Your SSH session goes on without it for up to{' '}
            {GRACE_PERIOD} — tap below to reattach.
          </p>
          <button
            type="button"
            className="rounded-md border border-amber-500 bg-amber-900/50 px-3 py-1.5 text-xs font-medium text-amber-50 active:bg-amber-800/60"
            onClick={() => terminal?.link.connect()}
          >
            Reconnect
          </button>
        </div>
      )}
      {ended && (
        <div className="mx-3 mt-2 rounded-md border border-amber-700/60 bg-amber-950/40 p-3 text-sm text-amber-100">
          <p className="mb-3 font-medium">Session ended: {describeEnd(closedReason)}</p>
          <button
            type="button"
            className="rounded-md border border-amber-500 bg-amber-900/50 px-3 py-1.5 text-xs font-medium text-amber-50 active:bg-amber-800/60"
            onClick={() => setScreen('connect')}
          >
            Start a new connection
          </button>
        </div>
      )}
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden bg-[var(--tap-bg)]" />
      {terminal && !ended && (
        <KeyHelperBar
          enabled={canType}
          onKey={(data) => terminal.input.press(data)}
          onPaste={(text) => terminal.input.paste(text)}
        />
      )}
      {hostPrompt && (
        <HostFingerprintDialog
          fingerprint={hostPrompt.fingerprint}
          knownHost={hostPrompt.knownHost}
          mismatch={hostPrompt.mismatch}
          expiresInMs={hostPrompt.expiresInMs}
          onTrust={() => answerHostPrompt(true)}
          onReject={() => answerHostPrompt(false)}
        />
      )}
    </div>
  )
}
