import type { Terminal } from '@xterm/xterm'
import { create } from 'zustand'
import type { TerminalInput } from '../lib/terminal-input'

/** What other parts of the app do with the terminal. */
interface TerminalState {
  terminal: { term: Terminal; input: TerminalInput } | null
  /** Its text is shown as a page, to select from it. */
  selecting: boolean
  setSelecting: (selecting: boolean) => void
}

export const useTerminalStore = create<TerminalState>((set) => ({
  terminal: null,
  selecting: false,
  setSelecting: (selecting) => set({ selecting }),
}))
