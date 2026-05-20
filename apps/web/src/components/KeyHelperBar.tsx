import { useState } from 'react'

type HelperKey = {
  label: string
  data: string
  /** Optional accent (used for destructive / signal keys like Ctrl+C). */
  variant?: 'default' | 'accent' | 'danger'
  /** Wider button for multi-char labels. */
  wide?: boolean
}

const NAV_KEYS: HelperKey[] = [
  { label: 'Esc', data: '\x1b', wide: true },
  { label: 'Tab', data: '\t', wide: true },
  { label: '↑', data: '\x1b[A' },
  { label: '↓', data: '\x1b[B' },
  { label: '←', data: '\x1b[D' },
  { label: '→', data: '\x1b[C' },
]

const CTRL_KEYS: HelperKey[] = [
  { label: '^C', data: '\x03', variant: 'danger' },
  { label: '^D', data: '\x04', variant: 'danger' },
  { label: '^L', data: '\x0c' },
  { label: '^Z', data: '\x1a' },
  { label: '^R', data: '\x12' },
  { label: '^A', data: '\x01' },
  { label: '^E', data: '\x05' },
  { label: '^U', data: '\x15' },
  { label: '^W', data: '\x17' },
]

const SYMBOL_KEYS: HelperKey[] = [
  { label: '|', data: '|' },
  { label: '/', data: '/' },
  { label: '\\', data: '\\' },
  { label: '-', data: '-' },
  { label: '_', data: '_' },
  { label: '~', data: '~' },
  { label: '$', data: '$' },
  { label: '*', data: '*' },
  { label: '"', data: '"' },
  { label: "'", data: "'" },
  { label: '`', data: '`' },
]

export interface KeyHelperBarProps {
  onSend: (data: string) => void
  /** Called after a key is pressed so the terminal can re-focus its hidden input. */
  onAfterPress?: () => void
}

export function KeyHelperBar({ onSend, onAfterPress }: KeyHelperBarProps) {
  const [pasting, setPasting] = useState(false)
  const [pasteError, setPasteError] = useState<string | null>(null)

  const trigger = (data: string) => {
    onSend(data)
    onAfterPress?.()
  }

  const handlePaste = async () => {
    setPasteError(null)
    if (!navigator.clipboard?.readText) {
      setPasteError('clipboard API unavailable')
      return
    }
    setPasting(true)
    try {
      const text = await navigator.clipboard.readText()
      if (text) trigger(text)
    } catch (err: any) {
      setPasteError(err?.message ?? 'paste denied')
    } finally {
      setPasting(false)
    }
  }

  return (
    <div className="shrink-0 border-t border-[var(--tap-border)] bg-[var(--tap-bg-elev)]">
      {pasteError && (
        <div className="px-3 py-1 text-[11px] text-rose-300">paste failed: {pasteError}</div>
      )}
      <div
        className="flex items-center gap-1.5 overflow-x-auto px-2 py-1.5"
        style={{ WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none' }}
        role="toolbar"
        aria-label="Mobile helper keys"
      >
        {NAV_KEYS.map((k) => (
          <KeyButton key={`nav-${k.label}`} k={k} onTrigger={trigger} />
        ))}
        <Divider />
        {CTRL_KEYS.map((k) => (
          <KeyButton key={`ctrl-${k.label}`} k={k} onTrigger={trigger} />
        ))}
        <Divider />
        {SYMBOL_KEYS.map((k) => (
          <KeyButton key={`sym-${k.label}`} k={k} onTrigger={trigger} />
        ))}
        <Divider />
        <button
          type="button"
          disabled={pasting}
          onPointerDown={(e) => {
            e.preventDefault()
            void handlePaste()
          }}
          className="shrink-0 select-none rounded-md border border-sky-700 bg-sky-900/40 px-3 py-1.5 text-sm font-medium text-sky-100 transition-colors active:bg-sky-800/60 disabled:opacity-50"
          aria-label="Paste from clipboard"
        >
          {pasting ? '…' : '📋 Paste'}
        </button>
      </div>
    </div>
  )
}

function KeyButton({ k, onTrigger }: { k: HelperKey; onTrigger: (data: string) => void }) {
  const variantClass =
    k.variant === 'danger'
      ? 'border-rose-700/60 bg-rose-950/30 text-rose-100 active:bg-rose-900/60'
      : k.variant === 'accent'
        ? 'border-sky-700 bg-sky-900/30 text-sky-100 active:bg-sky-800/60'
        : 'border-[var(--tap-border)] bg-[var(--tap-bg)] text-[var(--tap-text)] active:bg-slate-800/60 active:border-slate-600'
  return (
    <button
      type="button"
      tabIndex={-1}
      onPointerDown={(e) => {
        e.preventDefault()
        onTrigger(k.data)
      }}
      className={`shrink-0 select-none rounded-md border px-3 py-1.5 text-sm transition-colors ${
        k.wide ? 'min-w-[3.5rem]' : 'min-w-[2.5rem]'
      } ${variantClass}`}
      aria-label={k.label}
    >
      {k.label}
    </button>
  )
}

function Divider() {
  return <span aria-hidden className="mx-1 inline-block h-6 w-px shrink-0 bg-[var(--tap-border)]" />
}
