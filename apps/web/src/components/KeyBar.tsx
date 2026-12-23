import type { ReactNode } from 'react'
import type { Terminal } from '@xterm/xterm'
import { copyText, pasteInto } from '../lib/clipboard'
import { CTRL_KEYS, findKeys } from '../lib/keys'
import { useLayout } from '../lib/layout'
import type { Hold, Modifiers, TerminalInput } from '../lib/terminal-input'
import { useTerminalStore } from '../store/terminal'
import { useUIStore } from '../store/ui'
import { Cap } from './Cap'
import type { IconName } from './Icon'

const ARROWS: { label: string; data: string; icon: IconName }[] = [
  { label: 'Left', data: '\x1b[D', icon: 'left' },
  { label: 'Down', data: '\x1b[B', icon: 'downKey' },
  { label: 'Up', data: '\x1b[A', icon: 'up' },
  { label: 'Right', data: '\x1b[C', icon: 'right' },
]

/** The keys that phones don't have. */
export function KeyBar({
  enabled,
  modifiers,
  input,
  term,
}: {
  /** False while nobody would get what is typed. */
  enabled: boolean
  modifiers: Modifiers
  input: TerminalInput
  term: Terminal
}) {
  const chosen = useUIStore((s) => s.keys)
  const landscape = useLayout() === 'landscape'

  // Not with `disabled`: tapping a disabled button closes the on-screen keyboard.
  const press = (data: string) => {
    if (enabled) input.press(data)
  }
  const hold = (key: keyof Modifiers) => {
    if (enabled) input.hold(key)
  }

  const main = (
    <>
      <Cap label="Esc" onPress={() => press('\x1b')} />
      <Cap label="Tab" onPress={() => press('\t')} />
      <HoldCap label="Ctrl" hold={modifiers.ctrl} onPress={() => hold('ctrl')} />
      <HoldCap label="Alt" hold={modifiers.alt} onPress={() => hold('alt')} />
      {ARROWS.map(({ label, data, icon }) => (
        <Cap key={label} label={label} icon={icon} repeats onPress={() => press(data)} />
      ))}
    </>
  )
  const paste = () => {
    if (enabled) void pasteInto(input)
  }
  const others = findKeys(chosen).map(({ label, data, name }) => (
    <Cap
      key={label}
      label={name ?? label}
      className="min-w-[45px] px-2 font-mono"
      onPress={() => press(data)}
    >
      {label}
    </Cap>
  ))

  if (landscape) {
    return (
      <Keys
        enabled={enabled}
        className="no-scrollbar flex gap-[3px] overflow-x-auto [&>*]:min-w-[46px]"
      >
        {main}
        <Cap label="Paste" icon="paste" onPress={paste} />
        <Cap label="Copy" icon="copy" onPress={() => copyFrom(term)} />
        {others}
      </Keys>
    )
  }
  return (
    <div className="deck shrink-0 space-y-1 pt-3 pb-[max(6px,var(--safe-bottom))]">
      <Keys enabled={enabled} className="grid grid-cols-8 gap-[3px] px-1.5">
        {main}
      </Keys>
      {modifiers.ctrl !== 'off' ? (
        <CtrlKeys enabled={enabled} onPress={press} className="px-1.5" />
      ) : (
        <Keys enabled={enabled} className="no-scrollbar flex gap-[3px] overflow-x-auto px-1.5">
          {/* What is on the screen can be copied without a connection, too. */}
          <Cap label="Copy" icon="copy" className="px-3" onPress={() => copyFrom(term)}>
            Copy
          </Cap>
          <Cap label="Paste" icon="paste" className="px-3" onPress={paste}>
            Paste
          </Cap>
          {others}
        </Keys>
      )}
    </div>
  )
}

function Keys({
  label = 'Keys',
  enabled,
  className,
  children,
}: {
  label?: string
  enabled: boolean
  className: string
  children: ReactNode
}) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      aria-disabled={!enabled}
      className={`${className} ${enabled ? '' : 'opacity-60 saturate-50'}`}
    >
      {children}
    </div>
  )
}

/** Combinations that shells and full-screen programs use most. */
function CtrlKeys({
  enabled,
  onPress,
  className,
}: {
  enabled: boolean
  onPress: (data: string) => void
  className: string
}) {
  return (
    <Keys
      label="With Ctrl"
      enabled={enabled}
      className={`no-scrollbar flex gap-[3px] overflow-x-auto ${className}`}
    >
      {CTRL_KEYS.map(({ letter, does }) => (
        <Cap
          key={letter}
          label={`Ctrl ${letter}${does ? `, ${does}` : ''}`}
          tone="butter"
          className="min-w-[45px] px-3"
          onPress={() => onPress(letter.toLowerCase())}
        >
          {letter}
          {does && <span className="text-[15px] font-bold">{does}</span>}
        </Cap>
      ))}
    </Keys>
  )
}

/** Above the keys, as long as Ctrl or Alt waits for one. */
export function HoldHint({
  height,
  modifiers: { ctrl, alt },
  onPress,
}: {
  height: number
  modifiers: Modifiers
  onPress: (data: string) => void
}) {
  const landscape = useLayout() === 'landscape'
  const held = [ctrl !== 'off' && 'Ctrl', alt !== 'off' && 'Alt'].filter(Boolean).join(' and ')
  const kept = ctrl === 'kept' || alt === 'kept'
  return (
    <div
      className="absolute inset-x-0 bottom-0 flex items-center gap-3 border-t-[3px] border-ink bg-butter px-3.5 text-sm font-extrabold"
      style={{ height }}
    >
      <p role="status" className="min-w-0 truncate">
        {held} {held.includes('and') ? 'are' : 'is'} held
        {kept ? ' until you tap it again.' : ' for the next key.'}
        {!kept && !landscape && ' Tap twice to keep it.'}
      </p>
      {landscape && ctrl !== 'off' && (
        <CtrlKeys enabled onPress={onPress} className="min-w-0 flex-1" />
      )}
    </div>
  )
}

function HoldCap({ label, hold, onPress }: { label: string; hold: Hold; onPress: () => void }) {
  return (
    <Cap
      label={hold === 'kept' ? `${label}, kept` : label}
      pressed={hold !== 'off'}
      tone={hold === 'off' ? 'cream' : 'yellow'}
      onPress={onPress}
    >
      <span className={hold === 'kept' ? 'border-b-[3px] border-ink' : ''}>{label}</span>
    </Cap>
  )
}

/** Phones can't select in the terminal itself, so they get its text as a page. */
function copyFrom(term: Terminal): void {
  if (term.hasSelection()) void copyText(term.getSelection())
  else useTerminalStore.getState().setSelecting(true)
}
