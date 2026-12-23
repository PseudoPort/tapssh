/**
 * Everything that gets typed into the terminal: from a keyboard, the key bar
 * and the clipboard, and what the terminal itself has to say.
 */

import type { Terminal } from '@xterm/xterm'
import { ask } from '../store/questions'
import { isTouch } from './layout'
import type { TerminalLink } from './terminal-link'

/**
 * What a terminal sends without anyone touching it: answers to a program that
 * asks for the cursor position, a color or the kind of terminal, and reports
 * that it gained or lost the focus.
 */
const AUTOMATIC = /^\x1b(\[[?>]?[\d;]*(\$y|[cnRt])|\[[IO]|[\]P][^\x07\x1b]*(\x07|\x1b\\))$/
const MOUSE = /^\x1b\[<[\d;]+[Mm]$/

/** 'next' lets go after one key, 'kept' only when it is pressed again. */
export type Hold = 'off' | 'next' | 'kept'

/** Ctrl and Alt of the key bar. */
export interface Modifiers {
  ctrl: Hold
  alt: Hold
}

export const NO_MODIFIERS: Modifiers = { ctrl: 'off', alt: 'off' }

export class TerminalInput {
  /**
   * True while output from before is drawn again. The questions in it have been
   * answered long ago, and doing that again would type garbage into the shell.
   */
  replaying = false
  private modifiers = NO_MODIFIERS
  /** The word that an on-screen keyboard is still busy with. */
  private word = ''
  /** A word that must not reach the shell. */
  private dropped = ''
  private readonly encoder = new TextEncoder()

  constructor(
    private readonly term: Terminal,
    private readonly link: TerminalLink,
    private readonly onModifiers: (modifiers: Modifiers) => void,
  ) {
    term.onData((data) => {
      if (this.dropped && data.includes(this.dropped)) return
      // Some keyboards type what is on their clipboard. xterm.js itself only
      // sends a line feed in one of these.
      if (data.length > 1 && data.includes('\n')) return void this.paste(data)
      if (MOUSE.test(data)) this.send(data)
      else if (!AUTOMATIC.test(data)) this.send(this.modified(data))
      else if (!this.replaying) link.input(this.encoder.encode(data), true)
    })
    // Mouse reports in the oldest format are raw bytes rather than text.
    term.onBinary((data) => link.input(Uint8Array.from(data, (c) => c.charCodeAt(0))))

    const { element, textarea } = term
    textarea?.addEventListener('compositionupdate', (ev) => {
      this.word = ev.data
      // Later, because the text field only gets the word after this event.
      if (this.word && this.holding()) setTimeout(() => this.takeLetter())
    })
    textarea?.addEventListener('compositionend', () => (this.word = ''))

    // Ahead of xterm.js, which pastes without asking.
    const onPaste = (ev: ClipboardEvent) => {
      ev.preventDefault()
      ev.stopImmediatePropagation()
      void this.paste(ev.clipboardData?.getData('text/plain') ?? '')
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

  /** Ctrl or Alt of the key bar: once for the next key, twice to keep it, and again to let go. */
  hold(key: keyof Modifiers): void {
    this.afterWord(() => {
      const next = { off: 'next', next: 'kept', kept: 'off' } as const
      this.setModifiers({ ...this.modifiers, [key]: next[this.modifiers[key]] })
    })
  }

  async paste(text: string): Promise<void> {
    // An escape character could end the bracketed paste early.
    const safe = text.replaceAll('\x1b', '')
    if (!safe) return
    await new Promise<void>((done) => this.afterWord(done))
    if (/[\r\n]/.test(safe) && !this.term.modes.bracketedPasteMode) {
      const lines = safe.split(/[\r\n]+/).filter(Boolean).length
      const agreed = await ask({
        title: `Paste ${lines} line${lines === 1 ? '' : 's'}?`,
        text: 'This program takes every pasted line as if you pressed Enter after it.',
        yes: 'Paste',
      })
      if (!agreed) return
    }
    this.setModifiers(NO_MODIFIERS)
    this.term.paste(safe)
    if (!isTouch()) this.term.focus()
  }

  private send(data: string): void {
    this.link.input(this.encoder.encode(data))
  }

  private holding(): boolean {
    return this.modifiers.ctrl !== 'off' || this.modifiers.alt !== 'off'
  }

  private setModifiers(modifiers: Modifiers): void {
    this.modifiers = modifiers
    this.onModifiers(modifiers)
  }

  /** What a key means with the ones that are held, which let go after that. */
  private modified(data: string): string {
    if (!this.holding()) return data
    const { ctrl, alt } = this.modifiers
    this.setModifiers({
      ctrl: ctrl === 'kept' ? ctrl : 'off',
      alt: alt === 'kept' ? alt : 'off',
    })
    return withModifiers(data, ctrl !== 'off', alt !== 'off')
  }

  /**
   * An on-screen keyboard started a word while Ctrl or Alt was held. That was
   * meant for its letter alone, and right away.
   */
  private takeLetter(): void {
    const { word } = this
    if (!word || !this.holding()) return
    this.send(this.modified([...word].at(-1)!))
    this.dropped = word
    this.letGoOfWord(() => (this.dropped = ''))
  }

  /**
   * On-screen keyboards hold back a word until it is finished, and xterm.js only
   * sends it then. Finish it now, so that what follows doesn't overtake it.
   */
  private afterWord(then: () => void): void {
    const { term, word } = this
    if (!word) return then()
    let sent = false
    const listener = term.onData((data) => {
      if (data.includes(word)) sent = true
    })
    this.letGoOfWord(() => {
      listener.dispose()
      if (!sent) term.input(word)
      then()
    })
  }

  private letGoOfWord(then: () => void): void {
    this.word = ''
    // Losing the focus is what makes the keyboard let go of the word. xterm.js
    // looks for it a moment later, when the browser may have cleared it already.
    this.term.blur()
    this.term.focus()
    setTimeout(then)
  }
}

/** The code for a key together with Ctrl and Alt, as xterm sends it. */
export function withModifiers(data: string, ctrl: boolean, alt: boolean): string {
  // Arrows, Home, End and F1 to F4, and then the ones with a number.
  const letter = /^\x1b[[O]([A-DFHP-S])$/.exec(data)
  const number = /^\x1b\[(\d+)~$/.exec(data)
  const code = 1 + (alt ? 2 : 0) + (ctrl ? 4 : 0)
  if (letter) return `\x1b[1;${code}${letter[1]}`
  if (number) return `\x1b[${number[1]};${code}~`
  if ([...data].length > 1) return data // Words from a keyboard that suggests them.
  return (alt ? '\x1b' : '') + (ctrl ? controlCode(data) : data)
}

function controlCode(key: string): string {
  const code = key.toUpperCase().charCodeAt(0)
  if (code >= 0x40 && code <= 0x5f) return String.fromCharCode(code - 0x40) // @, A to Z, [ \ ] ^ _
  if (key === '?') return '\x7f'
  if (key === '/' || key === '-') return '\x1f'
  return key === ' ' ? '\0' : key
}
