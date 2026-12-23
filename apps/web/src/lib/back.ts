import { useEffect, useRef } from 'react'

/**
 * The back gesture of a phone closes what is on top: a sheet, a page, an open
 * file. For that, the history of the browser has one entry for each of them.
 */

/** From the bottom to the top. */
const layers: (() => void)[] = []
/** Set while the browser is on its way back because of us, not of the person. */
let returning: ReturnType<typeof setTimeout> | undefined
let scheduled: ReturnType<typeof setTimeout> | undefined

const depth = () => (history.state as { layers?: number } | null)?.layers ?? 0

/** `close` may also ask something first, or do nothing. */
export function useBack(close: () => void, active = true): void {
  const latest = useRef(close)
  useEffect(() => {
    latest.current = close
  })
  useEffect(() => {
    schedule() // Even if it isn't: a refresh keeps the history, but not what was open.
    if (!active) return
    const layer = () => latest.current()
    layers.push(layer)
    return () => {
      layers.splice(layers.indexOf(layer), 1)
      schedule()
    }
  }, [active])
}

/** Later, because a sheet often closes in the same moment as the next one opens. */
function schedule(): void {
  scheduled ??= setTimeout(() => {
    scheduled = undefined
    matchHistory()
  })
}

function matchHistory(): void {
  if (returning !== undefined) return
  const missing = layers.length - depth()
  for (let i = 0; i < missing; i++) history.pushState({ layers: depth() + 1 }, '')
  if (missing >= 0) return
  returning = setTimeout(arrived, 1000) // In case the browser never gets there.
  history.go(missing)
}

function arrived(): void {
  clearTimeout(returning)
  returning = undefined
  matchHistory()
}

window.addEventListener('popstate', () => {
  if (returning !== undefined) return arrived()
  for (const close of layers.slice(depth()).reverse()) close()
  schedule() // One of them may have stayed.
})
