import { useEffect } from 'react'
import { create } from 'zustand'

export type Screen = 'connect' | 'terminal' | 'files' | 'settings'

const TERMINAL_FONT_KEY = 'tapssh:terminal-font-size'
const EDITOR_FONT_KEY = 'tapssh:editor-font-size'
export const FONT_MIN = 9
export const FONT_MAX = 28

function clampFontSize(n: number): number {
  return Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(n)))
}

function readFontSize(key: string, fallback: number): number {
  try {
    const n = parseInt(localStorage.getItem(key) ?? '', 10)
    return Number.isFinite(n) ? clampFontSize(n) : fallback
  } catch {
    return fallback
  }
}

function saveFontSize(key: string, n: number): number {
  const size = clampFontSize(n)
  try { localStorage.setItem(key, String(size)) } catch {}
  return size
}

interface UIState {
  screen: Screen
  setScreen: (s: Screen) => void
  /** Font sizes (px). Survive tab switches and full reload. */
  terminalFontSize: number
  setTerminalFontSize: (n: number) => void
  editorFontSize: number
  setEditorFontSize: (n: number) => void
  /**
   * True when the on-screen keyboard is up (heuristic: visualViewport is
   * meaningfully shorter than window.innerHeight). Used to hide the bottom
   * nav so the helper bar can sit directly on top of the keyboard.
   */
  keyboardOpen: boolean
  setKeyboardOpen: (b: boolean) => void
}

export const useUIStore = create<UIState>((set) => ({
  screen: 'connect',
  setScreen: (s) => set({ screen: s }),
  terminalFontSize: readFontSize(TERMINAL_FONT_KEY, 14),
  setTerminalFontSize: (n) => set({ terminalFontSize: saveFontSize(TERMINAL_FONT_KEY, n) }),
  editorFontSize: readFontSize(EDITOR_FONT_KEY, 13),
  setEditorFontSize: (n) => set({ editorFontSize: saveFontSize(EDITOR_FONT_KEY, n) }),
  keyboardOpen: false,
  setKeyboardOpen: (b) => set({ keyboardOpen: b }),
}))

/**
 * Sync visual viewport changes into:
 *   - `--app-h` CSS var (drives html/body/#root height so flex layouts
 *      collapse properly when the soft keyboard pops up)
 *   - `--app-top` CSS var (how far the browser moved the page up to show the
 *      focused input, so the app can follow)
 *   - `keyboardOpen` boolean in the store
 *
 * Mount once in App. Uses VisualViewport API where available, falls back
 * to plain window.resize.
 */
export function useViewportSync() {
  const setKeyboardOpen = useUIStore((s) => s.setKeyboardOpen)
  useEffect(() => {
    const vv = window.visualViewport
    const KEYBOARD_THRESHOLD_PX = 80

    const update = () => {
      // Zooming into the page makes the viewport smaller too, but that is no keyboard.
      const scale = vv?.scale ?? 1
      const h = (vv?.height ?? window.innerHeight) * scale
      // Never further than there is room for, which an overscroll can ask for.
      const room = Math.max(0, window.innerHeight - h)
      const top = scale === 1 ? Math.min(vv?.offsetTop ?? 0, room) : 0

      document.documentElement.style.setProperty('--app-h', `${h}px`)
      document.documentElement.style.setProperty('--app-top', `${top}px`)
      setKeyboardOpen(window.innerHeight - h > KEYBOARD_THRESHOLD_PX)
    }

    update()
    if (vv) {
      vv.addEventListener('resize', update)
      vv.addEventListener('scroll', update)
    }
    window.addEventListener('resize', update)
    window.addEventListener('orientationchange', update)
    return () => {
      if (vv) {
        vv.removeEventListener('resize', update)
        vv.removeEventListener('scroll', update)
      }
      window.removeEventListener('resize', update)
      window.removeEventListener('orientationchange', update)
    }
  }, [setKeyboardOpen])
}
