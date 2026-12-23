import { useId, useState, type ComponentProps, type ReactNode } from 'react'
import { IconButton } from './Button'

interface TextFieldProps extends Omit<ComponentProps<'input'>, 'onChange'> {
  label: ReactNode
  value: string
  onChange: (value: string) => void
  /** What is wrong with it. */
  problem?: string | null
  /** At the end of the field, such as a button. */
  tail?: ReactNode
  /** For addresses, paths and codes. */
  mono?: boolean
}

export function TextField({
  label,
  value,
  onChange,
  problem,
  tail,
  mono = false,
  className = '',
  ...rest
}: TextFieldProps) {
  const id = useId()
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-[15px] font-extrabold">
        {label}
      </label>
      <div className={`well flex h-[50px] items-center pl-4 ${problem ? 'well-wrong' : ''}`}>
        <input
          id={id}
          className={`h-11 min-w-0 flex-1 bg-transparent text-base placeholder:text-brown/60 ${mono ? 'font-mono font-normal' : 'font-bold'} ${tail ? '' : 'pr-4'}`}
          value={value}
          onChange={(ev) => onChange(ev.target.value)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
          {...rest}
        />
        {tail}
      </div>
      {problem && <Problem id={`${id}-problem`}>{problem}</Problem>}
    </div>
  )
}

/** Spread onto a field for something that is no ordinary word. */
export const NO_HELP = {
  autoCapitalize: 'none',
  autoCorrect: 'off',
  spellCheck: false,
} as const

export function PasswordField({ label, ...rest }: TextFieldProps & { label: string }) {
  const [shown, setShown] = useState(false)
  return (
    <TextField
      label={label}
      type={shown ? 'text' : 'password'}
      mono={shown}
      {...NO_HELP}
      {...rest}
      tail={
        <IconButton
          icon="eye"
          label={`${shown ? 'Hide' : 'Show'} ${label.split(',')[0]!.toLowerCase()}`}
          aria-pressed={shown}
          className={shown ? 'text-leaf' : ''}
          onClick={() => setShown(!shown)}
        />
      }
    />
  )
}

export function Problem({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="mt-1.5 text-[15px] leading-snug font-extrabold text-rust">
      {children}
    </p>
  )
}

/** A few choices in one piece, of which one is on. */
export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
  className = '',
}: {
  label: string
  options: { value: T; label: ReactNode }[]
  value: T
  onChange: (value: T) => void
  className?: string
}) {
  return (
    <div role="group" aria-label={label} className={`button flex gap-0 p-0 ${className}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          className={`${option.value === value ? 'button button-yellow text-[length:inherit]' : 'cursor-pointer'} -m-px min-h-[inherit] flex-1 self-stretch px-1 pb-[7px]`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** A number with a button on either side. */
export function Stepper({
  what,
  value,
  min,
  max,
  onChange,
}: {
  /** As in "Smaller editor text". */
  what: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
}) {
  return (
    <div className="flex items-center">
      <button
        type="button"
        className="key w-12 text-xl"
        aria-label={`Smaller ${what}`}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <output className="w-11 text-center font-fun text-lg font-normal">{value}</output>
      <button
        type="button"
        className="key w-12 text-xl"
        aria-label={`Larger ${what}`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </div>
  )
}
