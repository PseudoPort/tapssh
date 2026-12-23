import type { ComponentProps, ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

/** Yellow is for the main thing to do, coral for what can't be taken back. */
export type Tone = 'yellow' | 'cream' | 'coral' | 'night'

interface ButtonProps extends ComponentProps<'button'> {
  tone?: Tone
  icon?: IconName
}

export function Button({ tone = 'cream', icon, className = '', children, ...rest }: ButtonProps) {
  return (
    <button type="button" className={`button button-${tone} ${className}`} {...rest}>
      {icon && <Icon name={icon} size={20} weight={3.2} />}
      {children}
    </button>
  )
}

interface IconButtonProps extends ComponentProps<'button'> {
  icon: IconName
  /** What it does, for a screen reader and as a tooltip. */
  label: string
  iconSize?: number
}

/** A painted round button, for the corners of the screen. */
export function RoundButton({
  icon,
  label,
  iconSize = 24,
  className = '',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type="button"
      className={`round ${className}`}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} size={iconSize} weight={icon === 'gear' ? 2.4 : 3.4} />
    </button>
  )
}

/** Only the icon, on top of a piece. */
export function IconButton({
  icon,
  label,
  iconSize = 22,
  className = '',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type="button"
      className={`plain ${className}`}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} size={iconSize} weight={3} />
    </button>
  )
}

/** One of the things to do in a menu. */
export function MenuRow({
  icon,
  sub,
  danger = false,
  className = '',
  children,
  ...rest
}: ComponentProps<'button'> & { icon: IconName; sub?: ReactNode; danger?: boolean }) {
  return (
    <button
      type="button"
      className={`row stitched flex min-h-14 w-full items-center gap-3.5 rounded-xl px-2 py-1.5 text-left text-[17px] leading-tight font-extrabold disabled:opacity-50 ${danger ? 'text-rust' : ''} ${className}`}
      {...rest}
    >
      <Icon name={icon} size={23} />
      <span className="min-w-0 flex-1">
        {children}
        {sub && <span className="block text-sm font-bold text-brown">{sub}</span>}
      </span>
    </button>
  )
}
