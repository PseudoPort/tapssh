import { useEffect, useState } from 'react'
import { db } from '../lib/db'
import { endAllSessions, GRACE_PERIOD } from '../lib/session-storage'
import { useConnectStore } from '../store/connect'
import { useDraftsStore } from '../store/drafts'
import { useSessionStore } from '../store/session'
import { FONT_MAX, FONT_MIN, useUIStore } from '../store/ui'
import type { KnownHost } from '@tapssh/shared'

export function SettingsScreen() {
  const [profileCount, setProfileCount] = useState(0)
  const [historyCount, setHistoryCount] = useState(0)
  const [knownHosts, setKnownHosts] = useState<KnownHost[]>([])
  const terminalFontSize = useUIStore((s) => s.terminalFontSize)
  const setTerminalFontSize = useUIStore((s) => s.setTerminalFontSize)
  const editorFontSize = useUIStore((s) => s.editorFontSize)
  const setEditorFontSize = useUIStore((s) => s.setEditorFontSize)

  useEffect(() => {
    void reload()
  }, [])

  async function reload() {
    setProfileCount(await db.profiles.count())
    setHistoryCount(await db.history.count())
    setKnownHosts(await db.knownHosts.orderBy('lastSeenAt').reverse().toArray())
  }

  async function clearAll() {
    const question =
      'Erase all saved servers, history, trusted hosts and unsaved edits on this device? ' +
      'This also ends your running SSH sessions.'
    if (!confirm(question)) return
    const ending = endAllSessions()
    useSessionStore.getState().clear()
    useDraftsStore.getState().dropAllDrafts()
    useConnectStore.getState().clearForm()
    await db.profiles.clear()
    await db.history.clear()
    await db.knownHosts.clear()
    await reload()
    if (!(await ending)) {
      alert(
        `Erased. TapSSH could not be reached, though, so your sessions go on for up to ${GRACE_PERIOD}.`,
      )
    }
  }

  async function forgetHost(id: string) {
    if (!confirm(`Forget trusted fingerprint for "${id}"? You will be prompted again next connection.`)) return
    await db.knownHosts.delete(id)
    await reload()
  }

  return (
    <div className="safe-top mx-auto h-full max-w-xl space-y-6 overflow-y-auto px-4 py-6">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

      <section className="tap-card space-y-3 p-4">
        <h2 className="text-base font-semibold">Local data</h2>
        <p className="text-sm text-[var(--tap-text-mute)]">
          Profiles: {profileCount} · Logins recorded: {historyCount} · Trusted hosts: {knownHosts.length}
        </p>
        <button type="button" className="tap-btn" onClick={clearAll}>
          Erase local data
        </button>
      </section>

      <section className="tap-card space-y-2 p-4">
        <h2 className="text-base font-semibold">Trusted hosts</h2>
        {knownHosts.length === 0 ? (
          <p className="text-sm text-[var(--tap-text-mute)]">
            No trusted hosts yet. Hosts you accept during connect will show up here.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--tap-border)] text-sm">
            {knownHosts.map((h) => (
              <li key={h.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="font-mono text-xs">{h.id}</p>
                  <p className="break-all font-mono text-[11px] text-[var(--tap-text-mute)]">
                    {h.openssh}
                  </p>
                  <p className="mt-1 text-[10px] uppercase tracking-wide text-[var(--tap-text-mute)]">
                    {h.algorithm} · trusted {formatDate(h.trustedAt)} · last seen {formatDate(h.lastSeenAt)}
                  </p>
                </div>
                <button
                  type="button"
                  className="shrink-0 rounded-md border border-rose-700/60 bg-rose-950/30 px-2 py-1 text-[11px] text-rose-200"
                  onClick={() => void forgetHost(h.id)}
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="tap-card space-y-2 p-4">
        <h2 className="text-base font-semibold">Text size</h2>
        <FontSizeRow label="Terminal" size={terminalFontSize} onChange={setTerminalFontSize} />
        <FontSizeRow label="Editor" size={editorFontSize} onChange={setEditorFontSize} />
      </section>
    </div>
  )
}

function FontSizeRow({
  label,
  size,
  onChange,
}: {
  label: string
  size: number
  onChange: (n: number) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span>{label}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="tap-btn min-w-11 disabled:opacity-40"
          aria-label={`Smaller ${label.toLowerCase()} text`}
          disabled={size <= FONT_MIN}
          onClick={() => onChange(size - 1)}
        >
          −
        </button>
        <span className="w-12 text-center font-mono">{size}px</span>
        <button
          type="button"
          className="tap-btn min-w-11 disabled:opacity-40"
          aria-label={`Larger ${label.toLowerCase()} text`}
          disabled={size >= FONT_MAX}
          onClick={() => onChange(size + 1)}
        >
          +
        </button>
      </div>
    </div>
  )
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString()
  } catch {
    return iso
  }
}
