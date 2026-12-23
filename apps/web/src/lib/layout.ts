import { useSyncExternalStore } from 'react'

/**
 * - `phone`: one thing at a time
 * - `landscape`: a phone on its side, which has little height
 * - `desktop`: servers, files, editor and terminal side by side
 */
export type Layout = 'phone' | 'landscape' | 'desktop'

// The width keeps out a phone held upright whose keyboard takes most of the height.
const landscape = matchMedia(
  '(orientation: landscape) and (max-height: 480px) and (min-width: 540px)',
)
const wide = matchMedia('(min-width: 1024px)')
const touch = matchMedia('(pointer: coarse)')

const currentLayout = (): Layout =>
  landscape.matches ? 'landscape' : wide.matches ? 'desktop' : 'phone'

function subscribe(onChange: () => void): () => void {
  const listening = new AbortController()
  for (const query of [landscape, wide, touch]) {
    query.addEventListener('change', onChange, { signal: listening.signal })
  }
  return () => listening.abort()
}

export function useLayout(): Layout {
  return useSyncExternalStore(subscribe, currentLayout)
}

/** Whether fingers do most of the work, so that keys for them are worth their space. */
export function useTouch(): boolean {
  return useSyncExternalStore(subscribe, isTouch)
}

export const isTouch = () => touch.matches

/** What to call the device, in a sentence such as "Saved on this phone". */
export function useDevice(): 'phone' | 'browser' {
  return useTouch() ? 'phone' : 'browser'
}
