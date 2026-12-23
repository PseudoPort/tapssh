import { useEffect } from 'react'
import { create } from 'zustand'
import type { Server } from '../lib/db'
import type { Sorting } from '../lib/entries'
import { useLayout } from '../lib/layout'
import { load, save } from '../lib/storage'

/** Something that covers what was there before, until it is closed. */
export type Page =
  | { name: 'new-server' }
  | { name: 'change-server'; server: Server }
  | { name: 'settings' }
  | { name: 'key-bar' }
  | { name: 'trusted-servers' }

/** Colours of the terminal and the editor. */
export type Look = 'dark' | 'light' | 'paper'

/** Parts of the workspace that a large screen shows side by side. */
export interface Panes {
  files: boolean
  editor: boolean
  terminal: boolean
  /** In pixels. */
  filesWidth: number
  /** Of the terminal below the editor, in percent. */
  terminalHeight: number
}

export const FONT_MIN = 9
export const FONT_MAX = 28

/** What is remembered in localStorage, and under which name. */
interface Choices {
  terminalFontSize: number
  editorFontSize: number
  terminalLook: Look
  editorLook: Look
  panes: Panes
  /** The keys that were chosen for the second row, or null for the usual ones. */
  keys: string[] | null
  fileSorting: Sorting
}

const KEYS: Record<keyof Choices, string> = {
  terminalFontSize: 'tapssh:terminal-font-size',
  editorFontSize: 'tapssh:editor-font-size',
  terminalLook: 'tapssh:terminal-look',
  editorLook: 'tapssh:editor-look',
  panes: 'tapssh:panes',
  keys: 'tapssh:keys',
  fileSorting: 'tapssh:file-sorting',
}

const PANES: Panes = {
  files: true,
  editor: true,
  terminal: true,
  filesWidth: 316,
  terminalHeight: 42,
}

interface UIState extends Choices {
  /** On a phone. A large screen shows both. */
  view: 'home' | 'workspace'
  showHome: () => void
  showWorkspace: () => void
  tab: 'terminal' | 'files'
  setTab: (tab: UIState['tab']) => void
  pages: Page[]
  openPage: (page: Page) => void
  closePage: () => void
  /** Remembers it for the next visit as well. */
  choose: <K extends keyof Choices>(name: K, value: Choices[K]) => void
  /** The on-screen keyboard is up. */
  keyboardOpen: boolean
}

export const clampFontSize = (size: number) =>
  Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(size)))

function loadFontSize(key: string, usual: number): number {
  const size = load('local', key)
  return typeof size === 'number' ? clampFontSize(size) : usual
}

export const useUIStore = create<UIState>((set) => ({
  terminalFontSize: loadFontSize(KEYS.terminalFontSize, 14),
  editorFontSize: loadFontSize(KEYS.editorFontSize, 13),
  terminalLook: load('local', KEYS.terminalLook) ?? 'dark',
  editorLook: load('local', KEYS.editorLook) ?? 'paper',
  panes: { ...PANES, ...load<Partial<Panes>>('local', KEYS.panes) },
  keys: load('local', KEYS.keys),
  fileSorting: load('local', KEYS.fileSorting) ?? 'name',

  view: 'home',
  showHome: () => set({ view: 'home', pages: [] }),
  showWorkspace: () => set({ view: 'workspace', tab: 'terminal', pages: [] }),
  tab: 'terminal',
  setTab: (tab) => set({ tab }),
  pages: [],
  openPage: (page) => set((s) => ({ pages: [...s.pages, page] })),
  closePage: () => set((s) => ({ pages: s.pages.slice(0, -1) })),
  choose: (name, value) => {
    save('local', KEYS[name], value)
    set({ [name]: value })
  },
  keyboardOpen: false,
}))

/** On its side, a phone with an open keyboard has room for a few lines and nothing else. */
export function useCramped(): boolean {
  const landscape = useLayout() === 'landscape'
  const keyboardOpen = useUIStore((s) => s.keyboardOpen)
  return landscape && keyboardOpen
}

/** A smaller part of the screen than this is missing for other reasons than a keyboard. */
const KEYBOARD_THRESHOLD_PX = 80

/**
 * Follows what the on-screen keyboard leaves of the screen, in
 *   - `--app-h`: how much there is, for everything that fills the screen
 *   - `--app-top`: how far the browser moved the page up to show the focused
 *     input, so that the app can follow
 *   - `--safe-bottom`: what to keep clear of the rounded corners at the bottom,
 *     which the keyboard covers
 *   - `keyboardOpen` in the store
 */
export function useViewportSync(): void {
  useEffect(() => {
    const vv = window.visualViewport
    const update = () => {
      // Zooming into the page makes the viewport smaller too, but that is no keyboard.
      const scale = vv?.scale ?? 1
      const height = (vv?.height ?? window.innerHeight) * scale
      // Never further than there is room for, which an overscroll can ask for.
      const room = Math.max(0, window.innerHeight - height)
      const top = scale === 1 ? Math.min(vv?.offsetTop ?? 0, room) : 0

      const { style } = document.documentElement
      style.setProperty('--app-h', `${height}px`)
      style.setProperty('--app-top', `${top}px`)
      const keyboardOpen = window.innerHeight - height > KEYBOARD_THRESHOLD_PX
      if (keyboardOpen) style.setProperty('--safe-bottom', '0px')
      else style.removeProperty('--safe-bottom')
      useUIStore.setState({ keyboardOpen })
      if (keyboardOpen) requestAnimationFrame(showFocusedField)
    }

    update()
    const listening = new AbortController()
    const { signal } = listening
    vv?.addEventListener('resize', update, { signal })
    vv?.addEventListener('scroll', update, { signal })
    window.addEventListener('resize', update, { signal })
    window.addEventListener('orientationchange', update, { signal })
    return () => listening.abort()
  }, [])
}

/** A window that has become smaller may hide the field that the keyboard is for. */
function showFocusedField(): void {
  const field = document.activeElement
  if (field?.closest('dialog') && field.matches('input, textarea')) {
    field.scrollIntoView({ block: 'nearest' })
  }
}
