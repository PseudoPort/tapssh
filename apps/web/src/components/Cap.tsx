import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

const REPEAT_AFTER_MS = 400
const REPEAT_EVERY_MS = 60

/**
 * Pressing a button would take the focus from the terminal, and the on-screen
 * keyboard with it.
 */
const keepFocus = (ev: MouseEvent) => ev.preventDefault()

/** One key. It acts on click, because a finger that lands on it may be about to scroll the bar. */
export function Cap({
  label,
  icon,
  tone = 'cream',
  pressed,
  repeats = false,
  className = '',
  tabIndex = -1,
  onPress,
  children,
}: {
  label: string
  icon?: IconName
  tone?: 'cream' | 'yellow' | 'butter'
  pressed?: boolean
  /** As long as it is held down. */
  repeats?: boolean
  className?: string
  /** With a real keyboard, Tab belongs to the terminal. */
  tabIndex?: number
  onPress: () => void
  children?: ReactNode
}) {
  const latest = useRef(onPress)
  useEffect(() => {
    latest.current = onPress
  })
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const repeated = useRef(false)
  useEffect(() => () => clearTimeout(timer.current), [])

  const start = () => {
    repeated.current = false
    if (!repeats) return
    const again = () => {
      repeated.current = true
      latest.current()
      timer.current = setTimeout(again, REPEAT_EVERY_MS)
    }
    timer.current = setTimeout(again, REPEAT_AFTER_MS)
  }
  const stop = () => clearTimeout(timer.current)

  return (
    <button
      type="button"
      tabIndex={tabIndex}
      className={`key key-${tone} shrink-0 ${className}`}
      aria-label={label}
      aria-pressed={pressed}
      onMouseDown={keepFocus}
      onContextMenu={(ev) => ev.preventDefault()}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onClick={() => {
        if (!repeated.current) onPress()
      }}
    >
      {icon && <Icon name={icon} size={children ? 18 : 20} weight={3.2} />}
      {children ?? (icon ? null : label)}
    </button>
  )
}
