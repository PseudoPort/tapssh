/** Dates and times, in the time zone of whoever looks at them. */

const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const dayAndYear = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

const isToday = (date: Date) => date.toDateString() === new Date().toDateString()

/** '20:14' */
export const formatTime = (date: Date) => time.format(date)

/** '12 Dec', or '12 Dec 2024' for another year. */
export function formatDay(date: Date): string {
  const thisYear = date.getFullYear() === new Date().getFullYear()
  return (thisYear ? day : dayAndYear).format(date)
}

/** '20:14' for today, '12 Dec, 20:14' before. */
export function formatStart(iso: string): string {
  const date = new Date(iso)
  return isToday(date) ? formatTime(date) : `${formatDay(date)}, ${formatTime(date)}`
}

/** 'today 18:47' or '12 Dec', for files. Takes seconds. */
export function formatMtime(seconds: number | undefined): string {
  if (!seconds) return ''
  const date = new Date(seconds * 1000)
  return isToday(date) ? `today ${formatTime(date)}` : formatDay(date)
}

/** '2.1 KB' */
export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = bytes / 1024
  let unit = 0
  while (size >= 1023.95 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  // More than two digits before the point say enough.
  return `${size < 100 ? size.toFixed(1).replace(/\.0$/, '') : Math.round(size)} ${units[unit]}`
}
