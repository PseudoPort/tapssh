import { useEffect, useState } from 'react'
import { db, getPreferences } from '../lib/db'
import type { KnownHost, UserPreferences } from '@tapssh/shared'

export function SettingsScreen() {
  const [prefs, setPrefs] = useState<UserPreferences | null>(null)
  const [profileCount, setProfileCount] = useState(0)
  const [historyCount, setHistoryCount] = useState(0)
  const [knownHosts, setKnownHosts] = useState<KnownHost[]>([])

  useEffect(() => {
    void reload()
  }, [])

  async function reload() {
    setPrefs(await getPreferences())
    setProfileCount(await db.profiles.count())
    setHistoryCount(await db.history.count())
    setKnownHosts(await db.knownHosts.orderBy('lastSeenAt').reverse().toArray())
  }

  async function clearAll() {
    if (!confirm('Erase all saved server profiles, history, and trusted hosts on this device?')) return
    await db.profiles.clear()
    await db.history.clear()
    await db.knownHosts.clear()
    await reload()
  }

  async function forgetHost(id: string) {
    if (!confirm(`Forget trusted fingerprint for "${id}"? You will be prompted again next connection.`)) return
    await db.knownHosts.delete(id)
    await reload()
  }

  return (
    <div className="safe-top mx-auto max-w-xl space-y-6 overflow-y-auto px-4 py-6">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

      <section className="tap-card space-y-3 p-4">
        <h2 className="text-base font-semibold">Local data</h2>
        <p className="text-sm text-[var(--tap-text-mute)]">
          Profiles: {profileCount} · History: {historyCount} · Trusted hosts: {knownHosts.length}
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

      {prefs && (
        <section className="tap-card space-y-2 p-4 text-sm">
          <h2 className="text-base font-semibold">Preferences</h2>
          <pre className="overflow-x-auto rounded bg-black/30 p-2 text-xs">
            {JSON.stringify(prefs, null, 2)}
          </pre>
        </section>
      )}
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
