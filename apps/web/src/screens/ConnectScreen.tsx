import { useEffect, useState } from 'react'
import { db } from '../lib/db'
import { useSessionStore } from '../store/session'
import { useUIStore } from '../store/ui'
import type { ServerProfile } from '@tapssh/shared'

interface FormState {
  alias: string
  host: string
  port: string
  username: string
  authMethod: 'password' | 'privateKey'
  password: string
  privateKey: string
}

const blank: FormState = {
  alias: '',
  host: '',
  port: '22',
  username: '',
  authMethod: 'password',
  password: '',
  privateKey: '',
}

export function ConnectScreen() {
  const [form, setForm] = useState<FormState>(blank)
  const [profiles, setProfiles] = useState<ServerProfile[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const setSession = useSessionStore((s) => s.setSession)
  const setScreen = useUIStore((s) => s.setScreen)

  useEffect(() => {
    db.profiles.orderBy('lastConnectedAt').reverse().toArray().then(setProfiles)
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
    })
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    setBusy(true)
    try {
      const port = Number(form.port)
      if (!Number.isFinite(port) || port < 1 || port > 65535) {
        throw new Error('Port must be 1-65535.')
      }
      const body: Record<string, unknown> = {
        host: form.host.trim(),
        port,
        username: form.username.trim(),
      }
      if (form.authMethod === 'password') body.password = form.password
      else body.privateKey = form.privateKey

      const resp = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await resp.json()
      if (!data?.ok) throw new Error(data?.error ?? `HTTP ${resp.status}`)

      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      const profile: ServerProfile = {
        id,
        alias: form.alias.trim() || undefined,
        host: form.host.trim(),
        port,
        username: form.username.trim(),
        authMethod: form.authMethod,
        saveSecret: false,
        createdAt: now,
        updatedAt: now,
        lastConnectedAt: now,
      }
      await db.profiles.put(profile)

      setSession(data.sessionId, form.alias.trim() || `${form.username}@${form.host}`)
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

      <form onSubmit={submit} className="tap-card space-y-4 p-4">
        <h2 className="text-base font-semibold">Quick connect</h2>

        <input
          className="tap-input"
          placeholder="Alias (optional)"
          value={form.alias}
          onChange={(e) => setForm({ ...form, alias: e.target.value })}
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
            onChange={(e) => setForm({ ...form, host: e.target.value })}
            required
          />
          <input
            className="tap-input"
            placeholder="22"
            inputMode="numeric"
            value={form.port}
            onChange={(e) => setForm({ ...form, port: e.target.value })}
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
          onChange={(e) => setForm({ ...form, username: e.target.value })}
          required
        />
        <div className="flex gap-2">
          <button
            type="button"
            className={`tap-btn flex-1 ${form.authMethod === 'password' ? 'tap-btn-primary' : ''}`}
            onClick={() => setForm({ ...form, authMethod: 'password' })}
          >
            Password
          </button>
          <button
            type="button"
            className={`tap-btn flex-1 ${form.authMethod === 'privateKey' ? 'tap-btn-primary' : ''}`}
            onClick={() => setForm({ ...form, authMethod: 'privateKey' })}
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
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        ) : (
          <textarea
            className="tap-input min-h-[120px] py-3"
            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            value={form.privateKey}
            onChange={(e) => setForm({ ...form, privateKey: e.target.value })}
          />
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
                className="tap-card flex items-center justify-between p-4"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {p.alias ?? `${p.username}@${p.host}`}
                  </div>
                  <div className="truncate text-sm text-[var(--tap-text-mute)]">
                    {p.username}@{p.host}:{p.port} • {p.authMethod}
                  </div>
                </div>
                <button
                  type="button"
                  className="tap-btn"
                  onClick={() => loadProfile(p)}
                >
                  Use
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
