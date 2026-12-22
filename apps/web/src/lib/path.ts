/**
 * Posix-style path helpers used by the SFTP browser.
 * Always operate on the remote (server) path, not the browser URL.
 */

export function joinPath(...parts: string[]): string {
  const filtered = parts.filter((p) => p && p !== '.')
  if (filtered.length === 0) return '/'
  let joined = filtered.join('/').replace(/\/+/g, '/')
  if (!joined.startsWith('/')) joined = '/' + joined
  // Drop trailing slash unless we're at root.
  if (joined.length > 1 && joined.endsWith('/')) joined = joined.slice(0, -1)
  return joined
}

export function dirname(p: string): string {
  if (!p || p === '/') return '/'
  const idx = p.lastIndexOf('/')
  if (idx <= 0) return '/'
  return p.slice(0, idx)
}

export function basename(p: string): string {
  if (!p || p === '/') return '/'
  const trimmed = p.endsWith('/') ? p.slice(0, -1) : p
  const idx = trimmed.lastIndexOf('/')
  return idx === -1 ? trimmed : trimmed.slice(idx + 1)
}

/**
 * Split a path into breadcrumb segments with cumulative paths.
 * '/home/user/foo' → [
 *   { name: '/', path: '/' },
 *   { name: 'home', path: '/home' },
 *   { name: 'user', path: '/home/user' },
 *   { name: 'foo', path: '/home/user/foo' },
 * ]
 */
export function breadcrumbs(p: string): Array<{ name: string; path: string }> {
  const out: Array<{ name: string; path: string }> = [{ name: '/', path: '/' }]
  if (!p || p === '/') return out
  const parts = p.split('/').filter(Boolean)
  let cur = ''
  for (const part of parts) {
    cur += '/' + part
    out.push({ name: part, path: cur })
  }
  return out
}

/** SFTP returns Unix `mode` ints; bit 0o40000 = directory. */
export function isDirMode(mode: number | undefined): boolean {
  if (typeof mode !== 'number') return false
  return (mode & 0o170000) === 0o040000
}

export function isSymlinkMode(mode: number | undefined): boolean {
  if (typeof mode !== 'number') return false
  return (mode & 0o170000) === 0o120000
}

/**
 * Best-effort directory detection from longname when mode is missing.
 * `longname` looks like 'drwxr-xr-x  3 wahyu wahyu 4096 May  1 12:00 foo'.
 */
export function isDirLongname(longname: string | undefined): boolean {
  return !!longname && longname.charAt(0) === 'd'
}

export function isSymlinkLongname(longname: string | undefined): boolean {
  return !!longname && longname.charAt(0) === 'l'
}

export function formatBytes(n: number | undefined): string {
  if (n == null) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function formatMtime(secs: number | undefined): string {
  if (!secs) return ''
  // In the time zone of the person looking at it, like everything else on their phone.
  const d = new Date(secs * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
