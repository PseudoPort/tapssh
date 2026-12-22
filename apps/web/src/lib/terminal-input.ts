/**
 * Everything that gets typed into the terminal: from a keyboard, the key bar
 * and the clipboard, and what the terminal itself has to say.
 */

import type { Terminal } from '@xterm/xterm'
import type { TerminalLink } from './terminal-link'

/**
 * What a terminal sends without anyone touching it: answers to a program that
 * asks for the cursor position, a color or the kind of terminal, and reports
 * that it gained or lost the focus.
 */
const AUTOMATIC = /^\x1b(\[[?>]?[\d;]*(\$y|[cnRt])|\[[IO]|[\]P][^\x07\x1b]*(\x07|\x1b\\))$/

export class TerminalInput {
  /**
   * True while output from before is drawn again. The questions in it have been
   * answered long ago, and doing that again would type garbage into the shell.
   */
  replaying = false
  /** The word that an on-screen keyboard is still busy with. */
  private word = ''

  constructor(
    private readonly term: Terminal,
    link: TerminalLink,
  ) {
    const encoder = new TextEncoder()
    term.onData((data) => {
      // Some keyboards type what is on their clipboard. xterm.js itself only
      // sends a line feed in one of these.
      if (data.length > 1 && data.includes('\n')) return this.paste(data)
      if (!AUTOMATIC.test(data)) link.input(encoder.encode(data))
      else if (!this.replaying) link.input(encoder.encode(data), true)
    })
    // Mouse reports in the oldest format are raw bytes rather than text.
    term.onBinary((data) => link.input(Uint8Array.from(data, (c) => c.charCodeAt(0))))

    const { element, textarea } = term
    textarea?.addEventListener('compositionupdate', (ev) => (this.word = ev.data))
    textarea?.addEventListener('compositionend', () => (this.word = ''))

    // Ahead of xterm.js, which pastes without asking.
    const onPaste = (ev: ClipboardEvent) => {
      ev.preventDefault()
      ev.stopImmediatePropagation()
      this.paste(ev.clipboardData?.getData('text/plain') ?? '')
    }
    element?.addEventListener('paste', onPaste, { capture: true })
  }

  /** A key of the key bar. */
  press(data: string): void {
    this.afterWord(() => {
      // Programs such as vim and less can ask for the other form of the arrow keys.
      const arrow = /^\x1b\[([A-D])$/.exec(data)
      const { applicationCursorKeysMode } = this.term.modes
      this.term.input(arrow && applicationCursorKeysMode ? `\x1bO${arrow[1]}` : data)
    })
  }

  paste(text: string): void {
    this.afterWord(() => {
      // An escape character could end the bracketed paste early.
      const safe = text.replaceAll('\x1b', '')
      if (!safe) return
      if (/[\r\n]/.test(safe) && !this.term.modes.bracketedPasteMode) {
        const lines = safe.split(/[\r\n]+/).filter(Boolean).length
        const question = `This program takes every pasted line as if you pressed Enter after it. Paste ${lines} line${lines === 1 ? '' : 's'}?`
        if (!confirm(question)) return
      }
      this.term.paste(safe)
      this.term.focus()
    })
  }

  /**
   * On-screen keyboards hold back a word until it is finished, and xterm.js only
   * sends it then. Finish it now, so that what follows doesn't overtake it.
   */
  private afterWord(then: () => void): void {
    const { term, word } = this
    if (!word) {
      then()
      return term.focus()
    }
    this.word = ''
    let sent = false
    const listener = term.onData((data) => {
      if (data.includes(word)) sent = true
    })
    // Losing the focus is what makes the keyboard let go of the word. xterm.js
    // looks for it a moment later, when the browser may have cleared it already.
    term.blur()
    term.focus()
    setTimeout(() => {
      listener.dispose()
      if (!sent) term.input(word)
      then()
    })
  }
}
