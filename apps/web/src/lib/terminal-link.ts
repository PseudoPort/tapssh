/**
 * A connection to a session, for its terminal or while it is still signing in.
 *
 * Phones suspend pages and drop connections all the time while the session
 * keeps running on the worker. So there is one live socket at most, output
 * continues where the last socket stopped, and what an old socket still has to
 * say is ignored.
 */

import type { ClientMessage, ServerMessage } from '@tapssh/shared'
import { bytesToBase64 } from './base64'
import { probeSession, sessionSocketUrl } from './session-api'

// Without traffic the edge closes a WebSocket after about 100 seconds.
const PING_INTERVAL_MS = 25_000
/** How long the other side may stay silent when an answer is due. */
const ANSWER_TIMEOUT_MS = 10_000
/** Shorter when someone just came back and is looking at the screen. */
const WAKE_TIMEOUT_MS = 3_000
/** Pauses between attempts to get back to the session. The last one repeats. */
const RETRY_AFTER_MS = [0, 2_000, 4_000, 8_000, 15_000, 30_000]
/** After a connection that lasted this long, the pauses start over. */
const LASTED_MS = 10_000

const INPUT_CHUNK_BYTES = 4 * 1024
const ACK_BYTES = 128 * 1024

export type LinkState = 'connecting' | 'open' | 'lost'

export interface TerminalLinkEvents {
  /** 'lost' until the next attempt, which comes by itself or with `connect()`. */
  onState: (state: LinkState) => void
  onMessage: (msg: ServerMessage) => void
  /** The session itself is over. Nothing follows. `at` is null if that was some time ago. */
  onEnd: (reason: string | null, at: Date | null) => void
}

export class TerminalLink {
  private ws: WebSocket | null = null
  private ended = false
  /** Position in the session's output up to which this terminal got everything. */
  private received: number | null = null
  private unacked = 0
  /** How often in a row the connection was lost. */
  private losses = 0
  private openedAt = Infinity
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pingTimer: ReturnType<typeof setInterval> | undefined
  /** Runs out when the other side is silent for too long. */
  private deadline: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly sessionId: string,
    private readonly events: TerminalLinkEvents,
  ) {}

  connect(): void {
    if (this.ended) return
    this.detach()
    this.events.onState('connecting')
    const query: Record<string, string> = { view: 'terminal' }
    if (this.received !== null) query.since = String(this.received)
    const ws = new WebSocket(sessionSocketUrl(this.sessionId, query))
    this.ws = ws
    this.deadline = setTimeout(() => void this.lose(), ANSWER_TIMEOUT_MS)
    ws.onopen = () => {
      this.openedAt = Date.now()
      this.unacked = 0
      this.send({ type: 'terminal.ack', bytes: 0 })
      this.pingTimer = setInterval(() => this.expectAnswer(ANSWER_TIMEOUT_MS), PING_INTERVAL_MS)
      this.events.onState('open')
    }
    ws.onmessage = (ev) => {
      clearTimeout(this.deadline)
      this.deadline = undefined
      const msg = JSON.parse(ev.data) as ServerMessage
      if (msg.type === 'terminal.output') this.received = msg.end
      if (msg.type === 'status' && msg.status === 'closed') this.end(msg.reason ?? null, new Date())
      else this.events.onMessage(msg)
    }
    ws.onclose = () => void this.lose()
  }

  /** Call when the page comes back into view or online. */
  wake(): void {
    this.losses = 0
    if (!this.ws) this.connect()
    // A socket can look open long after its connection died.
    else if (this.ws.readyState === WebSocket.OPEN) this.expectAnswer(WAKE_TIMEOUT_MS)
  }

  close(): void {
    this.ended = true
    this.detach()
  }

  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  /** `auto` for what the terminal says by itself, which counts from one terminal only. */
  input(data: Uint8Array, auto?: true): void {
    for (let i = 0; i < data.length; i += INPUT_CHUNK_BYTES) {
      const chunk = data.subarray(i, i + INPUT_CHUNK_BYTES)
      this.send({ type: 'terminal.input', data: bytesToBase64(chunk), auto })
    }
  }

  /** Output that has reached the screen, so that the worker sends no more than we can draw. */
  drawn(bytes: number): void {
    this.unacked += bytes
    if (this.unacked < ACK_BYTES) return
    this.send({ type: 'terminal.ack', bytes: this.unacked })
    this.unacked = 0
  }

  private expectAnswer(timeoutMs: number): void {
    this.send({ type: 'ping' })
    this.deadline ??= setTimeout(() => this.connect(), timeoutMs)
  }

  private async lose(): Promise<void> {
    if (Date.now() - this.openedAt > LASTED_MS) this.losses = 0
    this.detach()
    this.events.onState('connecting')
    // A refused socket doesn't say why, so ask.
    const session = await probeSession(this.sessionId)
    if (this.ws || this.ended) return
    if (session.state === 'gone') return this.end(session.reason, null)
    const pause = RETRY_AFTER_MS[Math.min(this.losses++, RETRY_AFTER_MS.length - 1)]!
    if (session.state === 'alive' && pause === 0) return this.connect()
    this.events.onState('lost')
    this.retryTimer = setTimeout(() => {
      // Not for a page that nobody looks at. That one gets a `wake()` later.
      if (document.visibilityState === 'visible') this.connect()
    }, pause || RETRY_AFTER_MS[1])
  }

  private end(reason: string | null, at: Date | null): void {
    this.close()
    this.events.onEnd(reason, at)
  }

  private detach(): void {
    clearTimeout(this.retryTimer)
    clearInterval(this.pingTimer)
    clearTimeout(this.deadline)
    this.deadline = undefined
    this.openedAt = Infinity
    if (!this.ws) return
    this.ws.onopen = this.ws.onmessage = this.ws.onclose = null
    this.ws.close()
    this.ws = null
  }
}
