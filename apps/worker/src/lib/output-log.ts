/**
 * The most recent terminal output, so that a browser can catch up when it
 * reattaches. Bytes are counted from the start of the session: `end` is the
 * position after the newest one, and a browser that says where it stopped only
 * gets what it missed.
 */

import { Buffer } from 'node:buffer'

const CAPACITY = 512 * 1024

/**
 * Terminal modes that programs switch on once and then rely on: application
 * cursor keys, line wrap, cursor visibility, the alternate screen, mouse and
 * focus reporting, and bracketed paste.
 */
const LASTING_MODES = new Set(
  '1 7 25 47 1000 1002 1003 1004 1005 1006 1015 1047 1049 2004'.split(' '),
)

export class OutputLog {
  end = 0
  private ring: Uint8Array | null = null
  /** Modes set by output that has since been dropped, in the order they were set. */
  private modes = new Map<string, 'h' | 'l'>()
  private droppedTail = ''

  private get start(): number {
    return Math.max(0, this.end - CAPACITY)
  }

  push(data: Uint8Array): void {
    this.ring ??= new Uint8Array(CAPACITY)
    const end = this.end + data.length
    const start = Math.max(0, end - CAPACITY)
    for (const piece of this.slice(this.start, Math.min(start, this.end))) this.drop(piece)
    if (start > this.end) this.drop(data.subarray(0, start - this.end))

    const kept = data.subarray(Math.max(0, data.length - CAPACITY))
    const at = (end - kept.length) % CAPACITY
    const first = kept.subarray(0, CAPACITY - at)
    this.ring.set(first, at)
    this.ring.set(kept.subarray(first.length), 0)
    this.end = end
  }

  /**
   * What a browser needs that has already shown everything up to `seen`. If
   * the rest is no longer all here, or `seen` is NaN because the browser is new,
   * it has to clear its terminal and start over.
   */
  since(seen: number): { reset: boolean; pieces: { data: Uint8Array; end: number }[] } {
    const reset = !(seen >= this.start && seen <= this.end)
    const from = reset ? this.start : seen
    const pieces: { data: Uint8Array; end: number }[] = []
    if (reset && this.modes.size > 0) {
      const restore = [...this.modes].map(([mode, action]) => `\x1b[?${mode}${action}`).join('')
      pieces.push({ data: Buffer.from(restore, 'latin1'), end: from })
    }
    let end = from
    for (const run of this.slice(from, this.end)) {
      for (let i = 0; i < run.length; i += 32 * 1024) {
        const data = run.subarray(i, i + 32 * 1024)
        end += data.length
        pieces.push({ data, end })
      }
    }
    return { reset, pieces }
  }

  /** The stored bytes from one position to another, in up to two runs. */
  private slice(from: number, to: number): Uint8Array[] {
    if (!this.ring || from >= to) return []
    const at = from % CAPACITY
    const first = this.ring.subarray(at, Math.min(CAPACITY, at + to - from))
    const rest = this.ring.subarray(0, to - from - first.length)
    return rest.length > 0 ? [first, rest] : [first]
  }

  private drop(data: Uint8Array): void {
    // Start with the end of the previous piece: a sequence may be cut in two.
    const text =
      this.droppedTail +
      Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1')
    for (const [match, modes, action] of text.matchAll(/\x1bc|\x1b\[\?([\d;]+)([hl])/g)) {
      if (match === '\x1bc') {
        this.modes.clear() // A full reset.
        continue
      }
      for (const mode of modes!.split(';')) {
        if (!LASTING_MODES.has(mode)) continue
        this.modes.delete(mode)
        this.modes.set(mode, action as 'h' | 'l')
      }
    }
    this.droppedTail = text.slice(-32)
  }
}
