import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import type { FitAddon } from '@xterm/addon-fit'
import type { Terminal as XTerm } from '@xterm/xterm'
import { base64ToBytes } from '../lib/base64'
import { useLayout, useTouch } from '../lib/layout'
import { contrastFor, TERMINAL_FONT, TERMINAL_THEMES, terminalFonts } from '../lib/looks'
import { recoverFromStaleBuild } from '../lib/stale-build'
import { NO_MODIFIERS, TerminalInput, type Modifiers } from '../lib/terminal-input'
import { TerminalLink, type LinkState } from '../lib/terminal-link'
import { enableZoom } from '../lib/terminal-zoom'
import { onWake } from '../lib/wake'
import { reloadPage } from '../store/drafts'
import { GRACE_PERIOD, type StoredSession } from '../store/running'
import { useSessionStore } from '../store/session'
import { useTerminalStore } from '../store/terminal'
import { useUIStore } from '../store/ui'
import { Button } from './Button'
import { EndedPanel } from './EndedPanel'
import { Icon } from './Icon'
import { HoldHint, KeyBar } from './KeyBar'

const LOST_STRIP_HEIGHT = 55

/** Longer than this, a font that is on its way has to wait for its turn. */
const FONT_TIMEOUT_MS = 1000

interface Parts {
  term: XTerm
  fit: FitAddon
  link: TerminalLink
  input: TerminalInput
}

export function Terminal({
  session,
  visible,
  bar = (keys) => keys,
}: {
  session: StoredSession
  visible: boolean
  /** Puts the keys into a bar with other things in it. */
  bar?: (keys: ReactNode) => ReactNode
}) {
  const { sessionId } = session
  const ended = useSessionStore((s) => s.ended !== null)
  const fontSize = useUIStore((s) => s.terminalFontSize)
  const look = useUIStore((s) => s.terminalLook)
  const touch = useTouch()

  const host = useRef<HTMLDivElement | null>(null)
  const [parts, setParts] = useState<Parts | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [linkState, setLinkState] = useState<LinkState>('connecting')
  /** Stays true while it tries again, until that has worked. */
  const [lost, setLost] = useState(false)
  const [modifiers, setModifiers] = useState(NO_MODIFIERS)

  useEffect(() => {
    let cancelled = false
    let close = () => {}

    openTerminal(sessionId, {
      onLink: (state) => {
        setLinkState(state)
        if (state !== 'connecting') setLost(state === 'lost')
      },
      onModifiers: setModifiers,
      isWanted: () => !cancelled,
      host: () => host.current!,
    })
      .then((opened) => {
        if (!opened) return
        close = opened.close
        setParts(opened.parts)
        useTerminalStore.setState({ terminal: opened.parts })
      })
      .catch((err) => {
        if (!cancelled && !recoverFromStaleBuild(err)) setLoadError(err?.message ?? String(err))
      })

    return () => {
      cancelled = true
      close()
      setParts(null)
      useTerminalStore.setState({ terminal: null, selecting: false })
    }
  }, [sessionId])

  // Only while it shows: the keyboard for something else is no reason to resize the shell.
  useEffect(() => {
    if (!parts || !visible || !host.current) return
    const { term, fit } = parts
    term.options.fontSize = fontSize
    // Runs once right away, and again when the keyboard or a rotation changes the space.
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [parts, visible, fontSize])

  useEffect(() => {
    if (!parts) return
    parts.term.options.theme = TERMINAL_THEMES[look]
    parts.term.options.minimumContrastRatio = contrastFor(look)
  }, [parts, look])

  const canType = linkState === 'open' && !ended
  const hint = touch && canType && (modifiers.ctrl !== 'off' || modifiers.alt !== 'off')
  const hintHeight = useLayout() === 'landscape' ? 58 : 40

  // What arrives while a key is held may need the lines below the hint.
  const [, measureAgain] = useReducer((times: number) => times + 1, 0)
  useEffect(() => {
    if (!parts || !hint) return
    const listener = parts.term.onWriteParsed(measureAgain)
    return () => listener.dispose()
  }, [parts, hint])

  // Both lie on top of the terminal, which keeps its size that way. It moves
  // instead, so that they hide as little as possible.
  let shift = 0
  if (parts && hint) shift = Math.min(0, spaceBelow(parts.term) - hintHeight)
  else if (parts && lost && !ended) shift = Math.min(LOST_STRIP_HEIGHT, spaceBelow(parts.term))

  return (
    <div className="flex h-full flex-col" style={{ background: TERMINAL_THEMES[look].background }}>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={host}
          className="absolute inset-x-2.5 top-2.5 bottom-1.5"
          style={shift ? { transform: `translateY(${shift}px)` } : undefined}
        />
        {!parts && !loadError && <p className="late p-4 text-[#9fb0c0]">Opening the terminal…</p>}
        {loadError && (
          <div className="board absolute inset-x-4 top-4 p-5">
            <p className="mb-3">The terminal failed to load: {loadError}</p>
            <Button onClick={reloadPage}>Reload</Button>
          </div>
        )}
        {parts && !ended && (lost || linkState === 'connecting') && (
          <LostStrip
            // Most of the time it is back before anyone would read this.
            className={lost ? '' : 'late'}
            text={lost ? 'No signal. Trying again…' : 'Connecting…'}
            onTry={lost ? () => parts.link.connect() : undefined}
            trying={linkState === 'connecting'}
          />
        )}
        {hint && (
          <HoldHint
            height={hintHeight}
            modifiers={modifiers}
            onPress={(key) => parts!.input.press(key)}
          />
        )}
      </div>
      {ended && <EndedPanel session={session} />}
      {bar(
        parts && !ended && touch && (
          <KeyBar enabled={canType} modifiers={modifiers} input={parts.input} term={parts.term} />
        ),
      )}
    </div>
  )
}

/** How much of the terminal is empty below its last line. */
function spaceBelow(term: XTerm): number {
  const { active } = term.buffer
  if (active.type === 'alternate') return 0 // Full-screen programs use every line.
  const height = term.element!.parentElement!.clientHeight
  const row = term.element!.querySelector('.xterm-rows')!.clientHeight / term.rows
  return Math.max(0, height - (active.cursorY + 1) * row)
}

function LostStrip({
  text,
  className,
  onTry,
  trying,
}: {
  text: string
  className: string
  onTry?: () => void
  trying: boolean
}) {
  return (
    <div
      role="status"
      className={`absolute inset-x-0 top-0 flex items-center gap-2.5 border-b-[3px] border-ink bg-butter py-1 pr-1.5 pl-3.5 ${className}`}
      style={{ minHeight: LOST_STRIP_HEIGHT }}
    >
      <Icon name="offline" size={24} />
      <p className="min-w-0 flex-1 text-[15px] leading-tight font-extrabold">
        {text}
        {onTry && (
          <span className="block text-sm font-bold text-brown">
            It keeps running for {GRACE_PERIOD}
          </span>
        )}
      </p>
      {onTry && (
        <button
          type="button"
          className="key h-11 px-3.5 text-[15px]"
          disabled={trying}
          onClick={onTry}
        >
          Try now
        </button>
      )}
    </div>
  )
}

interface Options {
  onLink: (state: LinkState) => void
  onModifiers: (modifiers: Modifiers) => void
  /** False once the terminal is no longer needed, for example because someone left. */
  isWanted: () => boolean
  host: () => HTMLElement
}

async function openTerminal(sessionId: string, { onLink, onModifiers, isWanted, host }: Options) {
  const fonts = terminalFonts()
  fonts.catch(() => {}) // Then another font has to do.
  const [{ Terminal: XTerm }, { FitAddon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/xterm/css/xterm.css'),
  ])
  const inTime = await Promise.race([
    fonts.then(
      () => true,
      () => true,
    ),
    new Promise<false>((done) => setTimeout(() => done(false), FONT_TIMEOUT_MS)),
  ])
  if (!isWanted()) return null

  const { terminalFontSize, terminalLook } = useUIStore.getState()
  const term = new XTerm({
    cursorBlink: true,
    fontFamily: TERMINAL_FONT,
    fontSize: terminalFontSize,
    theme: TERMINAL_THEMES[terminalLook],
    allowProposedApi: true,
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(host())
  fit.fit()
  if (!inTime) {
    void fonts.then(() => {
      if (!isWanted()) return
      // Only another name makes it measure the letters again.
      term.options.fontFamily = 'monospace'
      term.options.fontFamily = TERMINAL_FONT
      fit.fit()
    })
  }

  const link = new TerminalLink(sessionId, {
    onState: (state) => {
      onLink(state)
      // Starts the shell the first time, and only tells our size after that.
      if (state === 'open') link.send({ type: 'shell.start', rows: term.rows, cols: term.cols })
    },
    onMessage: (msg) => {
      switch (msg.type) {
        case 'terminal.opened':
          term.focus()
          break
        case 'resumed':
          if (msg.reset) {
            input.replaying = true
            term.write('\x1bc') // Full reset, in order with the output.
          }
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
      }
    },
    onEnd: (reason, at) => useSessionStore.getState().end(reason, at),
  })
  const input = new TerminalInput(term, link, onModifiers)

  const sendSize = () => link.send({ type: 'terminal.resize', rows: term.rows, cols: term.cols })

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

  const stopZoom = enableZoom(host())
  const stopWaking = onWake(() => link.wake())
  link.connect()

  const close = () => {
    stopWaking()
    stopZoom()
    clearTimeout(resizeTimer)
    // Only this page lets go. The session goes on without it.
    link.close()
    term.dispose()
  }
  return { parts: { term, fit, link, input } satisfies Parts, close }
}
