import type { ITheme } from '@xterm/xterm'
import type { Look } from '../store/ui'

export const LOOKS: { value: Look; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'paper', label: 'Paper' },
]

/** Colours that stay readable on both light backgrounds. */
const ON_LIGHT = {
  red: '#b42318',
  green: '#1b7340',
  yellow: '#8a5a00',
  blue: '#1d5fb8',
  magenta: '#8a2f9e',
  cyan: '#0b6f7f',
  white: '#6b6570',
  brightRed: '#d1372b',
  brightGreen: '#218a4d',
  brightYellow: '#a06a00',
  brightBlue: '#2f74d0',
  brightMagenta: '#a445b8',
  brightCyan: '#0f8496',
}

export const TERMINAL_THEMES: Record<Look, ITheme & { background: string; green: string }> = {
  dark: {
    background: '#101c2b',
    foreground: '#e6edf3',
    cursor: '#e6edf3',
    cursorAccent: '#101c2b',
    selectionBackground: '#375a85',
    black: '#24344a',
    red: '#ff8a7a',
    green: '#8fe0b0',
    yellow: '#ffd166',
    blue: '#7cc4ff',
    magenta: '#d3a6ff',
    cyan: '#74dbe6',
    white: '#d5dee8',
    brightBlack: '#7b8fa6',
    brightRed: '#ffaa9e',
    brightGreen: '#b0f0c8',
    brightYellow: '#ffe19a',
    brightBlue: '#a8d8ff',
    brightMagenta: '#e4c7ff',
    brightCyan: '#a4eef5',
    brightWhite: '#ffffff',
  },
  light: {
    ...ON_LIGHT,
    background: '#ffffff',
    foreground: '#1d2733',
    cursor: '#1d2733',
    cursorAccent: '#ffffff',
    selectionBackground: '#bcd6f7',
    black: '#1d2733',
    brightBlack: '#5b6775',
    brightWhite: '#1d2733',
  },
  paper: {
    ...ON_LIGHT,
    background: '#fff3d9',
    foreground: '#35264d',
    cursor: '#35264d',
    cursorAccent: '#fff3d9',
    selectionBackground: '#ffd98a',
    black: '#35264d',
    brightBlack: '#6a4a4a',
    brightWhite: '#35264d',
  },
}

/** Programs that expect a dark terminal print yellow or white text, which would vanish on paper. */
export const contrastFor = (look: Look) => (look === 'dark' ? 1 : 4.5)

export const TERMINAL_FONT =
  '"JetBrains Mono", "JetBrains Mono Symbols", ui-monospace, Menlo, "DejaVu Sans Mono", monospace'

/** The terminal measures its letters, so their fonts have to be there before it opens. */
export const terminalFonts = () =>
  Promise.all(
    ['400', '700'].flatMap((weight) => [
      document.fonts.load(`${weight} 14px "JetBrains Mono"`),
      document.fonts.load(`${weight} 14px "JetBrains Mono Symbols"`, '─'),
    ]),
  )
