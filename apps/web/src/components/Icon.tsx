import type { ReactNode } from 'react'

/** Lines on a grid of 24. */
const ICONS = {
  back: <path d="M15 4.5 7.5 12l7.5 7.5" />,
  next: <path d="M9 4.5 16.5 12 9 19.5" />,
  down: <path d="M5 9l7 7 7-7" />,
  plus: <path d="M12 4.5v15M4.5 12h15" />,
  minus: <path d="M4.5 12h15" />,
  x: <path d="M5.5 5.5l13 13M18.5 5.5l-13 13" />,
  check: <path d="M4.5 12.5l5 5L19.5 7" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="2.6" />
      <path d="M9.9 5.3L10.2 2.6L13.8 2.6L14.1 5.3L15.3 5.8L17.4 4.1L19.9 6.6L18.2 8.7L18.7 9.9L21.4 10.2L21.4 13.8L18.7 14.1L18.2 15.3L19.9 17.4L17.4 19.9L15.3 18.2L14.1 18.7L13.8 21.4L10.2 21.4L9.9 18.7L8.7 18.2L6.6 19.9L4.1 17.4L5.8 15.3L5.3 14.1L2.6 13.8L2.6 10.2L5.3 9.9L5.8 8.7L4.1 6.6L6.6 4.1L8.7 5.8Z" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5.5 5.5" />
    </>
  ),
  sort: <path d="M7 5v14M7 19l-3-3M7 19l3-3M13 7h7M13 12h5M13 17h3" />,
  folder: <path d="M3 6.5h6.5l2 2.5H21v10H3z" />,
  folderPlus: (
    <>
      <path d="M3 6.5h6.5l2 2.5H21v10H3z" />
      <path d="M12 11.5v5M9.5 14h5" />
    </>
  ),
  file: (
    <>
      <path d="M6 3h8l4 4.5V21H6z" />
      <path d="M14 3v5h4" />
    </>
  ),
  filePlus: (
    <>
      <path d="M6 3h8l4 4.5V21H6z" />
      <path d="M12 11v6M9 14h6" />
    </>
  ),
  dots: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3.6" />,
  upload: <path d="M12 16V4M7 8.5L12 4l5 4.5M4 16.5V20h16v-3.5" />,
  download: <path d="M12 4v12M7 11.5l5 4.5 5-4.5M4 16.5V20h16v-3.5" />,
  pencil: <path d="M4 20l1-4.5L16.5 4 20 7.5 8.5 19z" />,
  copy: (
    <>
      <path d="M8.5 8.5h11v11h-11z" />
      <path d="M15.5 5h-11v11" />
    </>
  ),
  paste: (
    <>
      <path d="M6 5.5h12V21H6z" />
      <path d="M9.5 3.5h5v4h-5z" />
    </>
  ),
  trash: <path d="M4.5 6.5h15M9 6V3.5h6V6M6.5 6.5l1 14h9l1-14" />,
  terminal: (
    <>
      <path d="M3.5 5h17v14h-17z" />
      <path d="M7 9.5l3 2.5-3 2.5M12.5 15h4" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="8" r="4.5" />
      <path d="M11.2 11.2L20 20M16.5 16.5l2.5-2.5" />
    </>
  ),
  lock: (
    <>
      <path d="M5.5 11h13v9.5h-13z" />
      <path d="M8.5 11V7.5a3.5 3.5 0 0 1 7 0V11" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3l8 3v6c0 5-3.6 7.8-8 9.5C7.6 19.8 4 17 4 12V6z" />
      <path d="M8.5 12l2.5 2.5 4.5-5" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5L22 20.5H2z" />
      <path d="M12 10v5M12 17.6v.01" />
    </>
  ),
  undo: (
    <>
      <path d="M8 5L3.5 9.5 8 14" />
      <path d="M4 9.5h9.5a5.5 5.5 0 0 1 0 11H9" />
    </>
  ),
  redo: (
    <>
      <path d="M16 5l4.5 4.5L16 14" />
      <path d="M20 9.5h-9.5a5.5 5.5 0 0 0 0 11H15" />
    </>
  ),
  offline: (
    <path d="M3 3l18 18M2.5 9.5a14 14 0 0 1 5-3M11.5 5.5a14 14 0 0 1 10 4M6 13.5a9 9 0 0 1 4-2.2M15 12a9 9 0 0 1 3 1.5M9.5 17a4 4 0 0 1 5 0M12 20.2v.01" />
  ),
  size: <path d="M2.5 18L7 6l4.5 12M4 14h6M14 18l3-8 3 8M15 15.5h4" />,
  left: <path d="M20 12H4.5M10 6l-6 6 6 6" />,
  right: <path d="M4 12h15.5M14 6l6 6-6 6" />,
  up: <path d="M12 20V4.5M6 10l6-6 6 6" />,
  downKey: <path d="M12 4v15.5M6 14l6 6 6-6" />,
  home: <path d="M3.5 11.5L12 4l8.5 7.5M6 10v10h12V10" />,
  select: <path d="M4 7V4h3M17 4h3v3M20 17v3h-3M7 20H4v-3M8 9.5h8M8 14.5h5" />,
  keys: (
    <>
      <path d="M2.5 6h19v12h-19z" />
      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7.5 14h9" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.3 9.5a2.7 2.7 0 1 1 3.9 2.4c-.8.4-1.2 1-1.2 1.9M12 16.8v.01" />
    </>
  ),
  power: <path d="M12 3.5v8M6.5 6.5a8 8 0 1 0 11 0" />,
  upFolder: (
    <>
      <path d="M9 20h6a4 4 0 0 0 4-4V6" transform="matrix(-1 0 0 1 24 0)" />
      <path d="M1.5 10L5 5.5 8.5 10" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 5v5h-5M4 19v-5h5" />
      <path d="M19 10A7.5 7.5 0 0 0 5.5 8M5 14a7.5 7.5 0 0 0 13.5 2" />
    </>
  ),
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof ICONS

export function Icon({
  name,
  size = 22,
  weight = 2.8,
  className = '',
}: {
  name: IconName
  size?: number
  /** Thickness of the lines. */
  weight?: number
  className?: string
}) {
  return (
    <svg
      className={`shrink-0 ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {ICONS[name]}
    </svg>
  )
}
