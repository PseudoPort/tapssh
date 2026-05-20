import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientMessage, HostKeyFingerprint, KnownHost, ServerMessage } from '@tapssh/shared'
import { useSessionStore } from '../store/session'
import { useUIStore } from '../store/ui'
import { KeyHelperBar } from '../components/KeyHelperBar'
import { HostFingerprintDialog } from '../components/HostFingerprintDialog'
import { checkHostTrust, trustHost } from '../lib/known-hosts'
function fitTerminal(rows: number, cols: number) {
  return { rows: Math.max(8, rows), cols: Math.max(20, cols) }
}

export function TerminalScreen() {
  const sessionId = useSessionStore((s) => s.sessionId)
  const status = useSessionStore((s) => s.status)
  const setStatus = useSessionStore((s) => s.setStatus)
  const serverLabel = useSessionStore((s) => s.serverLabel)
  const resumedFrames = useSessionStore((s) => s.resumedFrames)
  const setResumedFrames = useSessionStore((s) => s.setResumedFrames)
  const clearSession = useSessionStore((s) => s.clear)
  const initialFontSize = useUIStore((s) => s.terminalFontSize)
  const setTerminalFontSize = useUIStore((s) => s.setTerminalFontSize)

  const containerRef = useRef<HTMLDivElement | null>(null)
  const xtermRef = useRef<{ terminal: any; fit: any } | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const sendRef = useRef<((m: ClientMessage) => void) | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [sessionGone, setSessionGone] = useState(false)
  const [sessionGoneReason, setSessionGoneReason] = useState<string | null>(null)
  const [disconnected, setDisconnected] = useState(false)
  const reconnectFnRef = useRef<(() => void) | null>(null)
  const [hostPrompt, setHostPrompt] = useState<{
    fingerprint: HostKeyFingerprint
    knownHost: KnownHost | null
    mismatch: boolean
    expiresInMs: number
  } | null>(null)

  useEffect(() => {
    if (!sessionId || !containerRef.current) return
    let cancelled = false

    ;(async () => {
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit'),
        ])
        await import('@xterm/xterm/css/xterm.css')

        if (cancelled || !containerRef.current) return
        const term = new Terminal({
          cursorBlink: true,
          fontFamily: 'ui-monospace, "JetBrains Mono", Menlo, monospace',
          fontSize: initialFontSize,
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
        term.open(containerRef.current)
        try { fit.fit() } catch {}
        xtermRef.current = { terminal: term, fit }

        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
        const wsUrl = `${proto}//${location.host}/ws/session/${sessionId}`

        // ── Connection lifecycle ──
        // Strategy: NO auto-reconnect. Mobile browsers suspend WebSockets
        // aggressively, so we keep app-level keepalive while connected and
        // surface a manual "Reconnect" banner the moment the WS drops. The
        // Durable Object now keeps the SSH session alive for 24h on detach,
        // so manually reattaching is enough to resume — buffered output is
        // replayed automatically.
        const PING_MS = 25_000
        let pingTimer: ReturnType<typeof setInterval> | null = null
        let everReady = false

        const clearPing = () => {
          if (pingTimer) {
            clearInterval(pingTimer)
            pingTimer = null
          }
        }

        const giveUp = (reason: string) => {
          if (cancelled) return
          clearPing()
          reconnectFnRef.current = null
          setDisconnected(false)
          setStatus('closed')
          setSessionGone(true)
          setSessionGoneReason(reason)
        }

        const handleDrop = async () => {
          if (cancelled) return
          clearPing()
          // Probe worker for canonical state. If session is dead, show
          // "Session ended" — otherwise ask the user to reconnect manually.
          try {
            const resp = await fetch(`/api/sessions/${sessionId}/state`)
            if (resp.status === 404 || resp.status === 410) {
              giveUp('session no longer exists on server')
              return
            }
            if (resp.ok) {
              const data = (await resp.json()) as {
                status?: string
                closedReason?: string | null
              }
              if (data.status === 'closed') {
                giveUp(data.closedReason || 'session closed')
                return
              }
            }
          } catch {
            // Probe failed — likely offline. Surface manual reconnect anyway.
          }
          setDisconnected(true)
        }

        const connect = () => {
          if (cancelled) return
          const ws = new WebSocket(wsUrl)
          wsRef.current = ws
          ws.binaryType = 'arraybuffer'

          const send = (m: ClientMessage) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m))
          }
          sendRef.current = send

          ws.addEventListener('open', () => {
            const { rows, cols } = fitTerminal(term.rows, term.cols)
            // shell.start is idempotent server-side — it's a no-op if the
            // shell stream already exists from a previous attach. Sending it
            // here covers the first-attach case without breaking reattach.
            send({ type: 'shell.start', rows, cols })
            // Resize too, so the server picks up any layout changes that
            // happened while we were disconnected (rotated phone, etc.).
            send({ type: 'terminal.resize', rows, cols })
            setReady(true)
            setDisconnected(false)
            everReady = true
            // App-level keepalive. Without this, idle WS gets reaped by the
            // edge after ~100s and the user sees a sudden disconnect.
            clearPing()
            pingTimer = setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                send({ type: 'ping' })
              }
            }, PING_MS)
          })

          ws.addEventListener('message', (ev) => {
            let msg: ServerMessage
            try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '') as ServerMessage }
            catch { return }
            switch (msg.type) {
              case 'status':
                setStatus(msg.status)
                break
              case 'host.fingerprint': {
                const fp = msg.fingerprint
                const expiresInMs = msg.expiresInMs
                void (async () => {
                  const decision = await checkHostTrust(fp)
                  if (decision.kind === 'match') {
                    send({ type: 'host.trust' })
                    setHostPrompt(null)
                    return
                  }
                  setHostPrompt({
                    fingerprint: fp,
                    knownHost: decision.kind === 'mismatch' ? decision.known : null,
                    mismatch: decision.kind === 'mismatch',
                    expiresInMs,
                  })
                })()
                break
              }
              case 'terminal.opened':
                term.focus()
                // Force a fit + scrollToBottom on the next animation frame
                // — after a reattach the xterm viewport can be left in a
                // weird offset state that visually overlaps the helper bar.
                requestAnimationFrame(() => {
                  try {
                    xtermRef.current?.fit.fit()
                    term.scrollToBottom()
                  } catch {}
                })
                break
              case 'resumed':
                setResumedFrames(msg.frames)
                // The worker streams the buffered frames immediately after
                // this event. Wait a tick for them to flush, then refit and
                // pin the viewport to the bottom so the prompt sits cleanly
                // above the helper bar instead of behind it.
                setTimeout(() => {
                  try {
                    xtermRef.current?.fit.fit()
                    term.scrollToBottom()
                  } catch {}
                }, 120)
                break
              case 'terminal.output': {
                const bytes = atob(msg.data)
                const u8 = new Uint8Array(bytes.length)
                for (let i = 0; i < bytes.length; i++) u8[i] = bytes.charCodeAt(i)
                term.write(u8)
                break
              }
              case 'pong':
                // Keepalive ack — nothing to do, just proves the link is alive.
                break
              case 'error':
                term.write(`\r\n\x1b[31m[error] ${msg.message}\x1b[0m\r\n`)
                break
              case 'terminal.close':
                term.write(`\r\n\x1b[33m[shell closed, exit ${msg.code}]\x1b[0m\r\n`)
                break
            }
          })

          ws.addEventListener('close', (ev) => {
            clearPing()
            if (cancelled) {
              // Component is unmounting (tab navigation, refresh, etc.).
              // Do NOT touch the session store — the Durable Object is still
              // alive in its grace window.
              return
            }
            setReady(false)
            // Genuine server-side teardown: DO calls ws.close(1000, reason)
            // when SSH dies (grace-expired, ssh-error, host-rejected, exit).
            // No retry — the session is actually gone.
            if (ev.code === 1000 && ev.reason && ev.reason !== '') {
              giveUp(ev.reason)
              return
            }
            // Worker said "session closed" / "invalid id" via 410 / 400 on
            // the upgrade. The browser surfaces that as code 1006 + no
            // reason, so we probe to differentiate.
            void handleDrop()
          })

          ws.addEventListener('error', () => {
            if (cancelled) return
            setReady(false)
            // Don't trigger handleDrop here — `close` always fires after
            // `error`, and we don't want to double-handle.
          })
        }

        reconnectFnRef.current = () => {
          if (cancelled) return
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return
          setDisconnected(false)
          connect()
        }
        connect()

        // Network-state hooks: only auto-reconnect on these specific
        // foreground events, never on a timer. The user remains in control —
        // if they want to reconnect manually, they tap the banner button.
        const onOnline = () => {
          if (cancelled) return
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return
          setDisconnected(false)
          connect()
        }
        const onVisibility = () => {
          if (document.visibilityState === 'visible') onOnline()
        }
        window.addEventListener('online', onOnline)
        document.addEventListener('visibilitychange', onVisibility)

        // Note: handlers below use sendRef.current rather than a closed-over
        // `send` because the WebSocket is recreated on each reconnect. The
        // ref is updated inside `connect()` to always point at the live ws.
        term.onData((d: string) => {
          sendRef.current?.({ type: 'terminal.input', data: btoa(d) })
        })

        const onResize = () => {
          if (!xtermRef.current) return
          try {
            xtermRef.current.fit.fit()
            sendRef.current?.({
              type: 'terminal.resize',
              rows: term.rows,
              cols: term.cols,
            })
          } catch {}
        }
        window.addEventListener('resize', onResize)
        // VisualViewport fires when the on-screen keyboard pops up/down.
        // We refit the terminal on a microdelay so xterm sees the new
        // container size after the layout has reflowed.
        const onViewportResize = () => {
          requestAnimationFrame(onResize)
        }
        window.visualViewport?.addEventListener('resize', onViewportResize)

        // ── Pinch-to-zoom font size ──
        // xterm.js has no built-in pinch zoom. We track 2-finger distance,
        // map the ratio to font-size changes, and re-flow with FitAddon.
        // Constraints: fontSize 9–28 px, debounced resize broadcast to SSH.
        // Final size persists via the UI store so it survives tab switches.
        const FONT_MIN = 9
        const FONT_MAX = 28
        let pinchStartDist = 0
        let pinchStartFont = initialFontSize
        let pinchActive = false
        let resizeDebounce: ReturnType<typeof setTimeout> | null = null

        const distance = (a: Touch, b: Touch) => {
          const dx = a.clientX - b.clientX
          const dy = a.clientY - b.clientY
          return Math.sqrt(dx * dx + dy * dy)
        }

        const broadcastResize = () => {
          try {
            xtermRef.current?.fit.fit()
            const t = xtermRef.current?.terminal
            if (t) sendRef.current?.({ type: 'terminal.resize', rows: t.rows, cols: t.cols })
          } catch {}
        }

        const onTouchStart = (ev: TouchEvent) => {
          if (ev.touches.length === 2) {
            pinchActive = true
            pinchStartDist = distance(ev.touches[0]!, ev.touches[1]!)
            pinchStartFont = (term.options as any).fontSize ?? initialFontSize
            ev.preventDefault()
          }
        }

        const onTouchMove = (ev: TouchEvent) => {
          if (!pinchActive || ev.touches.length !== 2) return
          ev.preventDefault()
          const d = distance(ev.touches[0]!, ev.touches[1]!)
          if (pinchStartDist <= 0) return
          const ratio = d / pinchStartDist
          const next = Math.round(
            Math.max(FONT_MIN, Math.min(FONT_MAX, pinchStartFont * ratio)),
          )
          if (next !== (term.options as any).fontSize) {
            term.options.fontSize = next
            // fit() is cheap; SSH resize is the expensive part — debounce.
            try { xtermRef.current?.fit.fit() } catch {}
            if (resizeDebounce) clearTimeout(resizeDebounce)
            resizeDebounce = setTimeout(broadcastResize, 120)
          }
        }

        const onTouchEnd = (ev: TouchEvent) => {
          if (pinchActive && ev.touches.length < 2) {
            pinchActive = false
            // Final commit so server knows the new geometry even if the user
            // ended the gesture exactly at a pixel boundary.
            broadcastResize()
            const finalSize = (term.options as any).fontSize ?? initialFontSize
            setTerminalFontSize(finalSize)
          }
        }

        const host = containerRef.current
        if (host) {
          host.addEventListener('touchstart', onTouchStart, { passive: false })
          host.addEventListener('touchmove', onTouchMove, { passive: false })
          host.addEventListener('touchend', onTouchEnd)
          host.addEventListener('touchcancel', onTouchEnd)
        }

        // ── Ctrl/Cmd + wheel zoom (desktop / external keyboards) ──
        const onWheel = (ev: WheelEvent) => {
          if (!(ev.ctrlKey || ev.metaKey)) return
          ev.preventDefault()
          const cur = (term.options as any).fontSize ?? initialFontSize
          const next = Math.max(
            FONT_MIN,
            Math.min(FONT_MAX, cur + (ev.deltaY > 0 ? -1 : 1)),
          )
          if (next !== cur) {
            term.options.fontSize = next
            try { xtermRef.current?.fit.fit() } catch {}
            if (resizeDebounce) clearTimeout(resizeDebounce)
            resizeDebounce = setTimeout(() => {
              broadcastResize()
              setTerminalFontSize(next)
            }, 120)
          }
        }
        if (host) host.addEventListener('wheel', onWheel, { passive: false })

        ;(term as any)._tap_cleanup = () => {
          window.removeEventListener('resize', onResize)
          window.visualViewport?.removeEventListener('resize', onViewportResize)
          window.removeEventListener('online', onOnline)
          document.removeEventListener('visibilitychange', onVisibility)
          clearPing()
          if (host) {
            host.removeEventListener('touchstart', onTouchStart)
            host.removeEventListener('touchmove', onTouchMove)
            host.removeEventListener('touchend', onTouchEnd)
            host.removeEventListener('touchcancel', onTouchEnd)
            host.removeEventListener('wheel', onWheel)
          }
          if (resizeDebounce) clearTimeout(resizeDebounce)
        }
      } catch (err: any) {
        setBootError(err?.message ?? String(err))
      }
    })()

    return () => {
      cancelled = true
      setReady(false)
      sendRef.current = null
      if (wsRef.current) {
        // Important for reconnect-on-refresh: unmount/refresh must detach only.
        // Sending `disconnect` here would intentionally tear down the Durable
        // Object SSH session before the grace-period reattach can happen.
        try { wsRef.current.close() } catch {}
      }
      if (xtermRef.current) {
        try { (xtermRef.current.terminal as any)._tap_cleanup?.() } catch {}
        try { xtermRef.current.terminal.dispose() } catch {}
      }
      xtermRef.current = null
      wsRef.current = null
    }
  }, [sessionId, setStatus, setResumedFrames])

  const sendHelperKey = useCallback((data: string) => {
    const send = sendRef.current
    if (!send) return
    // Chunk long pastes so a single huge send doesn't stall the WS.
    const CHUNK = 1024
    for (let i = 0; i < data.length; i += CHUNK) {
      const slice = data.slice(i, i + CHUNK)
      send({ type: 'terminal.input', data: btoa(unicodeToLatin1(slice)) })
    }
  }, [])

  const refocusTerm = useCallback(() => {
    try { xtermRef.current?.terminal.focus() } catch {}
  }, [])

  const onHostTrust = useCallback(async () => {
    if (!hostPrompt) return
    try { await trustHost(hostPrompt.fingerprint) } catch {}
    sendRef.current?.({ type: 'host.trust' })
    setHostPrompt(null)
  }, [hostPrompt])

  const onHostReject = useCallback(() => {
    sendRef.current?.({ type: 'host.reject' })
    setHostPrompt(null)
  }, [])

  // Auto-dismiss the "Reattached — replayed N frames" toast after a few
  // seconds. It's nice to know it happened, not nice to keep staring at it.
  useEffect(() => {
    if (resumedFrames === null || resumedFrames === 0) return
    const t = setTimeout(() => setResumedFrames(null), 3500)
    return () => clearTimeout(t)
  }, [resumedFrames, setResumedFrames])

  if (!sessionId) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-[var(--tap-text-mute)]">
        Open a connection from the Connect tab to start a terminal session.
      </div>
    )
  }

  return (
    <div className="relative flex h-full flex-col">
      <header className="border-b border-[var(--tap-border)] bg-[var(--tap-bg-elev)] px-4 py-2 text-sm">
        <div className="flex items-center justify-between">
          <span className="font-medium">{serverLabel ?? 'session'}</span>
          <span className="text-[var(--tap-text-mute)]">
            {status === 'idle' ? '—' : status}
          </span>
        </div>
      </header>
      {bootError && (
        <p className="m-3 rounded-md border border-rose-700 bg-rose-950/40 p-3 text-sm text-rose-200">
          terminal failed to load: {bootError}
        </p>
      )}
      {resumedFrames !== null && resumedFrames > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-12 z-30 -translate-x-1/2 rounded-full border border-sky-700/60 bg-sky-950/80 px-3 py-1 text-[11px] text-sky-100 shadow-lg backdrop-blur transition-opacity duration-500">
          Reattached — replayed {resumedFrames} buffered frame{resumedFrames === 1 ? '' : 's'}
        </div>
      )}
      {disconnected && !sessionGone && (
        <div className="mx-3 mt-2 rounded-md border border-amber-700/60 bg-amber-950/40 p-3 text-sm text-amber-100">
          <p className="mb-2 font-medium">Disconnected.</p>
          <p className="mb-3 text-xs text-amber-200/80">
            The connection from this device dropped. Your SSH session is still alive on the server — tap below to reattach.
          </p>
          <button
            type="button"
            className="rounded-md border border-amber-500 bg-amber-900/50 px-3 py-1.5 text-xs font-medium text-amber-50 active:bg-amber-800/60"
            onClick={() => reconnectFnRef.current?.()}
          >
            Reconnect
          </button>
        </div>
      )}
      {sessionGone && (
        <div className="mx-3 mt-2 rounded-md border border-amber-700/60 bg-amber-950/40 p-3 text-sm text-amber-100">
          <p className="mb-2 font-medium">Session ended.</p>
          <p className="mb-3 text-xs text-amber-200/80">
            {sessionGoneReason
              ? `Reason: ${sessionGoneReason}.`
              : 'The SSH connection closed (timed out, server hung up, or grace period expired).'}
          </p>
          <button
            type="button"
            className="rounded-md border border-amber-500 bg-amber-900/50 px-3 py-1.5 text-xs font-medium text-amber-50 active:bg-amber-800/60"
            onClick={() => clearSession()}
          >
            Start a new connection
          </button>
        </div>
      )}
      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden bg-[var(--tap-bg)]" />
      {ready && <KeyHelperBar onSend={sendHelperKey} onAfterPress={refocusTerm} />}
      {hostPrompt && (
        <HostFingerprintDialog
          fingerprint={hostPrompt.fingerprint}
          knownHost={hostPrompt.knownHost}
          mismatch={hostPrompt.mismatch}
          expiresInMs={hostPrompt.expiresInMs}
          onTrust={() => void onHostTrust()}
          onReject={onHostReject}
        />
      )}
    </div>
  )
}

/**
 * `btoa` only accepts Latin-1. Convert any Unicode code points >0xff to UTF-8 bytes
 * first so paste of emoji or non-ASCII characters still encodes safely.
 */
function unicodeToLatin1(s: string): string {
  // TextEncoder → UTF-8 bytes → binary string for btoa.
  const bytes = new TextEncoder().encode(s)
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]!)
  return out
}
