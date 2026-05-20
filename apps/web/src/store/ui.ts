import { useEffect } from 'react'
import { create } from 'zustand'

export type Screen = 'connect' | 'terminal' | 'files' | 'settings'

const FONT_KEY = 'tapssh:terminal-font-size'
const FONT_MIN = 9
const FONT_MAX = 28
const FONT_DEFAULT = 14

function readPersistedFontSize(): number {
  try {
    const raw = localStorage.getItem(FONT_KEY)
    if (!raw) return FONT_DEFAULT
    const n = parseInt(raw, 10)
    if (!Number.isFinite(n)) return FONT_DEFAULT
    return Math.max(FONT_MIN, Math.min(FONT_MAX, n))
  } catch {
    return FONT_DEFAULT
  }
}

interface UIState {
  screen: Screen
  setScreen: (s: Screen) => void
  /** Terminal font size (px). Survives tab switches and full reload. */
  terminalFontSize: number
  setTerminalFontSize: (n: number) => void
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
  terminalFontSize: readPersistedFontSize(),
  setTerminalFontSize: (n) => {
    const clamped = Math.max(FONT_MIN, Math.min(FONT_MAX, Math.round(n)))
    try { localStorage.setItem(FONT_KEY, String(clamped)) } catch {}
    set({ terminalFontSize: clamped })
  },
  keyboardOpen: false,
  setKeyboardOpen: (b) => set({ keyboardOpen: b }),
}))

/**
 * Sync visual viewport changes into:
 *   - `--app-h` CSS var (drives html/body/#root height so flex layouts
 *      collapse properly when the soft keyboard pops up)
 *   - `--kb-inset` CSS var (height of the keyboard, in px)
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
      const h = vv?.height ?? window.innerHeight
      const offsetTop = vv?.offsetTop ?? 0
      const kbInset = Math.max(0, window.innerHeight - h - offsetTop)

      document.documentElement.style.setProperty('--app-h', `${h}px`)
      document.documentElement.style.setProperty('--kb-inset', `${kbInset}px`)
      setKeyboardOpen(kbInset > KEYBOARD_THRESHOLD_PX)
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
