import { clampFontSize, useUIStore } from '../store/ui'

/**
 * xterm.js has no zoom of its own. Two fingers on the terminal, or Ctrl/Cmd and
 * the wheel, change its text size. Returns a function that stops listening.
 */
export function enableZoom(host: HTMLElement): () => void {
  const size = () => useUIStore.getState().terminalFontSize
  const setSize = (n: number) => useUIStore.getState().choose('terminalFontSize', clampFontSize(n))
  let pinch: { distance: number; size: number } | null = null

  const onTouchStart = (ev: TouchEvent) => {
    if (ev.touches.length !== 2) return
    ev.preventDefault()
    pinch = { distance: fingerDistance(ev), size: size() }
  }
  const onTouchMove = (ev: TouchEvent) => {
    if (!pinch?.distance || ev.touches.length !== 2) return
    ev.preventDefault()
    setSize((pinch.size * fingerDistance(ev)) / pinch.distance)
  }
  const onTouchEnd = (ev: TouchEvent) => {
    if (ev.touches.length < 2) pinch = null
  }
  const onWheel = (ev: WheelEvent) => {
    if (!(ev.ctrlKey || ev.metaKey)) return
    ev.preventDefault()
    setSize(size() + (ev.deltaY > 0 ? -1 : 1))
  }

  const listening = new AbortController()
  const options = { passive: false, signal: listening.signal }
  host.addEventListener('touchstart', onTouchStart, options)
  host.addEventListener('touchmove', onTouchMove, options)
  host.addEventListener('touchend', onTouchEnd, options)
  host.addEventListener('touchcancel', onTouchEnd, options)
  host.addEventListener('wheel', onWheel, options)
  return () => listening.abort()
}

function fingerDistance({ touches }: TouchEvent): number {
  const [a, b] = [touches[0]!, touches[1]!]
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}
