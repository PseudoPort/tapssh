import { useEffect, useState } from 'react'
import type { ServerProfile } from '@tapssh/shared'
import { db, recentServers } from '../lib/db'
import {
  endSession,
  findRunningSessions,
  STILL_RUNNING,
  type PersistedSession,
} from '../lib/session-storage'
import { connect, useConnectStore } from '../store/connect'
import { useSessionStore } from '../store/session'
import { useUIStore } from '../store/ui'

export function ConnectScreen() {
  const form = useConnectStore((s) => s.form)
  const setForm = useConnectStore((s) => s.setForm)
  const [profiles, setProfiles] = useState<ServerProfile[]>([])
  const [running, setRunning] = useState<PersistedSession[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const setScreen = useUIStore((s) => s.setScreen)

  useEffect(() => {
    recentServers()
      .then(setProfiles)
      .catch((err) => console.error('could not read the recent servers', err))
    void findRunningSessions().then(setRunning)
  }, [])

  function loadProfile(p: ServerProfile) {
    setForm({
      alias: p.alias ?? '',
      host: p.host,
      port: String(p.port),
      username: p.username,
      authMethod: p.authMethod,
      password: '',
      privateKey: '',
      passphrase: '',
    })
  }

  async function removeProfile(p: ServerProfile) {
    if (!confirm(`Remove ${p.alias ?? `${p.username}@${p.host}`} from this list?`)) return
    await db.profiles.delete(p.id)
    setProfiles(await recentServers())
  }

  function resume(session: PersistedSession) {
    const { sessionId, resumeSession } = useSessionStore.getState()
    if (session.sessionId !== sessionId) resumeSession(session)
    setScreen('terminal')
  }

  async function end(session: PersistedSession) {
    const question = `End the session on ${session.serverLabel}? This stops what is running in it.`
    if (!confirm(question)) return
    if (!(await endSession(session.sessionId))) return alert(STILL_RUNNING)
    setRunning((all) => all.filter((s) => s.sessionId !== session.sessionId))
    const { sessionId, clear } = useSessionStore.getState()
    if (session.sessionId === sessionId) clear()
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    setBusy(true)
    try {
      await connect()
      setScreen('terminal')
    } catch (e: any) {
      setErr(e?.message ?? String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="safe-top mx-auto h-full max-w-xl space-y-6 overflow-y-auto px-4 py-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">TapSSH</h1>
        <p className="text-sm text-[var(--tap-text-mute)]">
          SSH and SFTP from the browser, mobile-first.
        </p>
      </header>

      {running.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-base font-semibold">Running sessions</h2>
          <ul className="space-y-2">
            {running.map((s) => (
              <li
                key={s.sessionId}
                className="tap-card flex items-center justify-between gap-3 p-4"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">{s.serverLabel}</div>
                  <div className="truncate text-sm text-[var(--tap-text-mute)]">{s.target}</div>
                  <div className="text-xs text-[var(--tap-text-mute)]">
                    since {formatStart(s.startedAt)}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button type="button" className="tap-btn" onClick={() => void end(s)}>
                    End
                  </button>
                  <button
                    type="button"
                    className="tap-btn tap-btn-primary"
                    onClick={() => resume(s)}
                  >
                    Resume
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <form onSubmit={submit} className="tap-card space-y-4 p-4">
        <h2 className="text-base font-semibold">Quick connect</h2>

        <input
          className="tap-input"
          placeholder="Alias (optional)"
          value={form.alias}
          onChange={(e) => setForm({ alias: e.target.value })}
        />
        <div className="grid grid-cols-3 gap-3">
          <input
            className="tap-input col-span-2"
            placeholder="host.example.com"
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={form.host}
            onChange={(e) => setForm({ host: e.target.value })}
            required
          />
          <input
            className="tap-input"
            placeholder="22"
            inputMode="numeric"
            value={form.port}
            onChange={(e) => setForm({ port: e.target.value })}
            required
          />
        </div>
        <input
          className="tap-input"
          placeholder="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={form.username}
          onChange={(e) => setForm({ username: e.target.value })}
          required
        />
        <div className="flex gap-2">
          <button
            type="button"
            className={`tap-btn flex-1 ${form.authMethod === 'password' ? 'tap-btn-primary' : ''}`}
            onClick={() => setForm({ authMethod: 'password' })}
          >
            Password
          </button>
          <button
            type="button"
            className={`tap-btn flex-1 ${form.authMethod === 'privateKey' ? 'tap-btn-primary' : ''}`}
            onClick={() => setForm({ authMethod: 'privateKey' })}
          >
            Private key
          </button>
        </div>

        {form.authMethod === 'password' ? (
          <input
            className="tap-input"
            type="password"
            placeholder="password"
            value={form.password}
            onChange={(e) => setForm({ password: e.target.value })}
          />
        ) : (
          <>
            <textarea
              className="tap-input min-h-[120px] py-3"
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={form.privateKey}
              onChange={(e) => setForm({ privateKey: e.target.value })}
            />
            <input
              className="tap-input"
              type="password"
              placeholder="passphrase (if the key has one)"
              autoComplete="off"
              value={form.passphrase}
              onChange={(e) => setForm({ passphrase: e.target.value })}
            />
          </>
        )}

        {err && (
          <p className="rounded-md border border-rose-700 bg-rose-950/40 p-3 text-sm text-rose-200">
            {err}
          </p>
        )}

        <button type="submit" className="tap-btn tap-btn-primary w-full" disabled={busy}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
        <p className="text-xs text-[var(--tap-text-mute)]">
          Saved only on this browser. Secrets are never persisted in MVP.
        </p>
      </form>

      {profiles.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-base font-semibold">Recent servers</h2>
          <ul className="space-y-2">
            {profiles.map((p) => (
              <li
                key={p.id}
                className="tap-card flex items-center justify-between gap-3 p-4"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {p.alias ?? `${p.username}@${p.host}`}
                  </div>
                  <div className="truncate text-sm text-[var(--tap-text-mute)]">
                    {p.username}@{p.host}:{p.port} • {p.authMethod}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    className="tap-btn"
                    aria-label={`Remove ${p.alias ?? `${p.username}@${p.host}`}`}
                    onClick={() => void removeProfile(p)}
                  >
                    ✕
                  </button>
                  <button type="button" className="tap-btn" onClick={() => loadProfile(p)}>
                    Use
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

function formatStart(iso: string): string {
  const start = new Date(iso)
  const today = start.toDateString() === new Date().toDateString()
  return start.toLocaleString([], {
    dateStyle: today ? undefined : 'short',
    timeStyle: 'short',
  })
}
