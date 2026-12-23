/**
 * JSON in the storage of the browser. That can be full or switched off, which
 * is no reason for the app to stop.
 */

type Area = 'local' | 'session'

// Merely mentioning them can throw.
const areas = { local: () => localStorage, session: () => sessionStorage }

export function load<T>(area: Area, key: string): T | null {
  try {
    return JSON.parse(areas[area]().getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

export function save(area: Area, key: string, value: unknown): void {
  try {
    areas[area]().setItem(key, JSON.stringify(value))
  } catch {
    /* Then it lasts as long as the page does. */
  }
}

export function discard(area: Area, key: string): void {
  try {
    areas[area]().removeItem(key)
  } catch {
    /* Unavailable, so there is nothing in it either. */
  }
}
