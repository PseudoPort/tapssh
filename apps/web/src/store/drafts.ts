import { create } from 'zustand'
import type { FileVersion } from '@tapssh/shared'
import type { TextFormat } from '../lib/text-file'

/**
 * Edits that aren't on the server yet. They are kept per server rather than
 * per session, and in sessionStorage too, so that neither a dropped connection
 * nor a refresh loses them.
 */
export interface Draft {
  /** `user@host:port` */
  target: string
  path: string
  text: string
  format: TextFormat
  /** The file on the server that these edits started from. */
  base: FileVersion
  /**
   * Texts sent to the server since then. Until it answers there is no telling
   * whether one of them is what the file contains now.
   */
  sent: string[]
}

interface DraftsState {
  drafts: Draft[]
  putDraft: (draft: Draft) => void
  dropDraft: (target: string, path: string) => void
  dropAllDrafts: () => void
}

const KEY = 'tapssh.drafts.v1'

const isFor = (target: string, path: string) => (d: Draft) =>
  d.target === target && d.path === path

export const useDraftsStore = create<DraftsState>((set) => ({
  drafts: readDrafts(),
  putDraft: (draft) =>
    set((s) => ({
      drafts: [...s.drafts.filter((d) => !isFor(draft.target, draft.path)(d)), draft],
    })),
  dropDraft: (target, path) =>
    set((s) => ({ drafts: s.drafts.filter((d) => !isFor(target, path)(d)) })),
  dropAllDrafts: () => set({ drafts: [] }),
}))

export function findDraft(target: string, path: string): Draft | undefined {
  return useDraftsStore.getState().drafts.find(isFor(target, path))
}

function readDrafts(): Draft[] {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as Draft[]
  } catch {
    return []
  }
}

let timer: ReturnType<typeof setTimeout> | undefined

/** Returns false if the storage is full or unavailable. They are still in memory then. */
function writeDrafts(): boolean {
  clearTimeout(timer)
  timer = undefined
  try {
    sessionStorage.setItem(KEY, JSON.stringify(useDraftsStore.getState().drafts))
    return true
  } catch {
    return false
  }
}

/** Closing the tab does lose them, so have the browser ask first. */
function warnBeforeUnload(ev: BeforeUnloadEvent) {
  ev.preventDefault()
}

function updateWarning({ drafts }: DraftsState) {
  if (drafts.length > 0) window.addEventListener('beforeunload', warnBeforeUnload)
  else window.removeEventListener('beforeunload', warnBeforeUnload)
}

updateWarning(useDraftsStore.getState())
useDraftsStore.subscribe((state) => {
  timer ??= setTimeout(writeDrafts, 500)
  updateWarning(state)
})

/** Drafts survive a reload, so there is no need to ask unless they could not be stored. */
export function reloadPage(): void {
  if (writeDrafts()) window.removeEventListener('beforeunload', warnBeforeUnload)
  location.reload()
}

// A phone may kill the page at any time after this.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && timer !== undefined) writeDrafts()
})
window.addEventListener('pagehide', () => {
  if (timer !== undefined) writeDrafts()
})
