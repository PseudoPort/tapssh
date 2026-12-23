/** What the entries of a folder are, and in which order to show them. */

import type { SftpEntry } from '@tapssh/shared'
import type { PictureName } from '../components/Picture'
import { formatBytes, formatMtime } from './format'
import { isDirLongname, isDirMode, isSymlinkLongname, isSymlinkMode } from './path'

export const isDirectory = (e: SftpEntry) => isDirMode(e.mode) || isDirLongname(e.longname)

export const isLink = (e: SftpEntry) => isSymlinkMode(e.mode) || isSymlinkLongname(e.longname)

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?)$/i
const ARCHIVE = /\.(zip|t?gz|tar|t?bz2?|t?xz|7z|rar|zst|jar|deb|rpm)$/i
const CODE =
  /\.(php|[cm]?[jt]sx?|py|rb|go|rs|java|kt|c|cc|cpp|h|hh|hpp|cs|swift|lua|pl|sh|bash|zsh|sql|html?|css|s[ac]ss|less|vue|svelte|json5?|ya?ml|toml|xml|ini|conf|env)$/i

export function pictureOf(entry: SftpEntry): PictureName {
  if (isDirectory(entry)) return 'icon-folder'
  if (isLink(entry)) return 'icon-link'
  if (IMAGE.test(entry.name)) return 'icon-image'
  if (ARCHIVE.test(entry.name)) return 'icon-archive'
  return CODE.test(entry.name) ? 'icon-code' : 'icon-file'
}

/** '2.1 KB, 12 Dec' */
export function describe(entry: SftpEntry): string {
  const what = isDirectory(entry) ? '' : isLink(entry) ? 'link' : formatBytes(entry.size)
  return [what, formatMtime(entry.mtime)].filter(Boolean).join(', ')
}

export type Sorting = 'name' | 'newest' | 'largest'

const byName = (a: SftpEntry, b: SftpEntry) =>
  a.name.localeCompare(b.name, undefined, { numeric: true })

const ORDERS: Record<Sorting, (a: SftpEntry, b: SftpEntry) => number> = {
  name: byName,
  newest: (a, b) => (b.mtime ?? 0) - (a.mtime ?? 0) || byName(a, b),
  largest: (a, b) => (b.size ?? 0) - (a.size ?? 0) || byName(a, b),
}

/** Folders come first, except by time, where what just changed is what matters. */
export function sortEntries(entries: SftpEntry[], sorting: Sorting): SftpEntry[] {
  const order = ORDERS[sorting]
  const folderFirst = (a: SftpEntry, b: SftpEntry) =>
    Number(isDirectory(b)) - Number(isDirectory(a))
  // The size of a folder says nothing about what is in it.
  const inFolders = sorting === 'largest' ? byName : order
  return [...entries].sort(
    (a, b) =>
      (sorting === 'newest' ? 0 : folderFirst(a, b)) ||
      (isDirectory(a) && isDirectory(b) ? inFolders : order)(a, b),
  )
}

/** 'photo.jpg', 2 → 'photo (2).jpg' */
export function numbered(name: string, n: number): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return `${stem} (${n})${name.slice(stem.length)}`
}

/** The path as one word for a shell. */
export function quoteForShell(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`
}

/** `~/site` for something in the home folder. */
export function shortPath(path: string, home: string | null): string {
  if (!home || home === '/') return path
  if (path === home) return '~'
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}
