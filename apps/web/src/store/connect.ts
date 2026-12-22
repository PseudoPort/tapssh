import { create } from 'zustand'
import type {
  CreateSessionError,
  CreateSessionRequest,
  CreateSessionResponse,
} from '@tapssh/shared'
import { recordFailedLogin, recordLogin, type Login } from '../lib/db'
import { useSessionStore } from './session'

export interface ConnectForm {
  alias: string
  host: string
  port: string
  username: string
  authMethod: 'password' | 'privateKey'
  password: string
  privateKey: string
  passphrase: string
}

const NO_SECRETS = { password: '', privateKey: '', passphrase: '' }
const EMPTY_FORM: ConnectForm = {
  alias: '',
  host: '',
  port: '22',
  username: '',
  authMethod: 'password',
  ...NO_SECRETS,
}

interface ConnectState {
  /**
   * Kept in memory until the login succeeds, so that a wrong password doesn't
   * mean typing everything again.
   */
  form: ConnectForm
  setForm: (changes: Partial<ConnectForm>) => void
  clearForm: () => void
}

export const useConnectStore = create<ConnectState>((set) => ({
  form: EMPTY_FORM,
  setForm: (changes) => set((s) => ({ form: { ...s.form, ...changes } })),
  clearForm: () => set({ form: EMPTY_FORM }),
}))

/** The login that was started from `form` and hasn't succeeded or failed yet. */
let pending: { sessionId: string; login: Login; form: ConnectForm } | null = null

/** Starts a session with what is in the form. Throws a message to show if there is none. */
export async function connect(): Promise<void> {
  const { form } = useConnectStore.getState()
  const login: Login = {
    alias: form.alias.trim() || undefined,
    host: form.host.trim(),
    port: Number(form.port),
    username: form.username.trim(),
    authMethod: form.authMethod,
  }
  const { host, port, username } = login
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be 1-65535.')
  }
  const request: CreateSessionRequest = { host, port, username }
  if (form.authMethod === 'password') {
    request.password = form.password
  } else {
    request.privateKey = form.privateKey
    if (form.passphrase) request.passphrase = form.passphrase
  }

  const resp = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  })
  const answer = (await resp.json().catch(() => null)) as
    | CreateSessionResponse
    | CreateSessionError
    | null
  if (!answer?.ok) throw new Error(answer?.error ?? `HTTP ${resp.status}`)

  pending = { sessionId: answer.sessionId, login, form }
  useSessionStore
    .getState()
    .startSession(
      answer.sessionId,
      login.alias ?? `${username}@${host}`,
      `${username}@${host}:${port}`,
    )
}

// Whether the login works only shows later, after the form has left the screen.
useSessionStore.subscribe(({ sessionId, status, loggedIn, closedReason }) => {
  if (!pending || pending.sessionId !== sessionId) return
  const { login, form } = pending
  if (loggedIn) {
    pending = null
    // Unless it has been filled in for the next server already.
    const now = useConnectStore.getState()
    if (hasSameSecrets(now.form, form)) now.setForm(NO_SECRETS)
    recordLogin(login).catch((err) => console.error('could not save the server', err))
  } else if (status === 'closed') {
    pending = null
    recordFailedLogin(login, closedReason).catch((err) =>
      console.error('could not record the login', err),
    )
  }
})

function hasSameSecrets(a: ConnectForm, b: ConnectForm): boolean {
  return (
    a.password === b.password && a.privateKey === b.privateKey && a.passphrase === b.passphrase
  )
}
