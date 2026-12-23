/**
 * Signing in to a server, from asking for the password until the terminal can
 * open. It has a connection of its own, so that whatever this tab shows stays
 * as it is until the login has succeeded.
 */

import { create } from 'zustand'
import type { CreateSessionRequest, HostKeyFingerprint, KnownHost } from '@tapssh/shared'
import { nameOf, recordFailedLogin, recordLogin, targetOf, type Login } from '../lib/db'
import { checkHostTrust, trustHost, type HostTrustDecision } from '../lib/known-hosts'
import { explainProblem, type LoginProblem } from '../lib/login-problems'
import { createSession, disconnectSession } from '../lib/session-api'
import { discard, load, save } from '../lib/storage'
import { TerminalLink } from '../lib/terminal-link'
import { forgetSession, rememberSession, type StoredSession } from './running'
import { useSessionStore } from './session'
import { useUIStore } from './ui'

/** Survives a refresh, for example while someone looks up the code of a server. */
const LOGIN_KEY = 'tapssh.login.v1'

/** Only ever in memory, and gone as soon as they have done their work. */
export interface Secrets {
  password: string
  privateKey: string
  /** The name of the key's file. */
  keyName: string
  passphrase: string
}

export const NO_SECRETS: Secrets = { password: '', privateKey: '', keyName: '', passphrase: '' }

/** "Is this the server that you meant?" */
export interface HostQuestion {
  fingerprint: HostKeyFingerprint
  /** The key that this server had before, if it is another one now. */
  known: KnownHost | null
  /** When the worker gives up waiting for an answer. */
  expiresAt: number
}

/** The steps of a login: finding the server, checking its identity, signing in. */
export type Step = 0 | 1 | 2

/** What the form for a new server contains. */
export interface ServerForm {
  /** As typed: an address or a whole ssh command. */
  address: string
  username: string
  host: string
  port: string
  alias: string
  authMethod: Login['authMethod']
  secrets: Secrets
}

const EMPTY_FORM: ServerForm = {
  address: '',
  username: '',
  host: '',
  port: '',
  alias: '',
  authMethod: 'password',
  secrets: NO_SECRETS,
}

interface LoginState {
  /** Who signs in where. null when nobody does. */
  login: Login | null
  secrets: Secrets
  /** Asking for the secrets, waiting for the server, or stopped by a problem. */
  stage: 'secrets' | 'waiting' | 'failed'
  step: Step
  problem: LoginProblem | null
  hostQuestion: HostQuestion | null
  setSecrets: (changes: Partial<Secrets>) => void
  /** Kept until a login succeeds, so that a mistake doesn't mean typing everything again. */
  form: ServerForm
  setForm: (changes: Partial<ServerForm>) => void
  setFormSecrets: (changes: Partial<Secrets>) => void
}

const NO_LOGIN = {
  login: null,
  secrets: NO_SECRETS,
  stage: 'secrets',
  step: 0,
  problem: null,
  hostQuestion: null,
} as const

export const useLoginStore = create<LoginState>((set) => ({
  ...NO_LOGIN,
  setSecrets: (changes) => set((s) => ({ secrets: { ...s.secrets, ...changes } })),
  form: EMPTY_FORM,
  setForm: (changes) => set((s) => ({ form: { ...s.form, ...changes } })),
  setFormSecrets: (changes) =>
    set(({ form }) => ({ form: { ...form, secrets: { ...form.secrets, ...changes } } })),
}))

const { setState: set, getState: get } = useLoginStore

/** The attempt under way. */
let current: { session: StoredSession; link: TerminalLink } | null = null
/** Counts attempts, to tell whether one was cancelled while it waited. */
let attempts = 0

/** Asks for the password or the key of a server. */
export function askToSignIn(login: Login): void {
  set({ ...NO_LOGIN, login })
}

export async function signIn(login: Login, secrets: Secrets): Promise<void> {
  const attempt = ++attempts
  set({ ...NO_LOGIN, login, secrets, stage: 'waiting' })
  const { host, port, username } = login
  const request: CreateSessionRequest = { host, port, username }
  if (login.authMethod === 'password') {
    request.password = secrets.password
  } else {
    request.privateKey = secrets.privateKey
    if (secrets.passphrase) request.passphrase = secrets.passphrase
  }

  let sessionId: string
  try {
    sessionId = await createSession(request)
  } catch (err) {
    if (attempt === attempts) fail(err instanceof Error ? err.message : String(err))
    return
  }
  if (attempt !== attempts) return void disconnectSession(sessionId)
  follow({
    sessionId,
    serverLabel: nameOf(login),
    target: targetOf(login),
    startedAt: new Date().toISOString(),
    login,
    signingIn: true,
  })
}

/** Goes on with a login that was under way before a refresh. */
export function resumeLogin(): void {
  const session = load<StoredSession>('session', LOGIN_KEY)
  if (!session?.login) return
  set({ ...NO_LOGIN, login: session.login, stage: 'waiting' })
  follow(session)
}

export function tryAgain(): void {
  const { login, secrets } = get()
  if (!login) return
  // A refresh keeps the login, but not its secrets.
  if (isComplete(login.authMethod, secrets)) void signIn(login, secrets)
  else askToSignIn(login)
}

export const isComplete = (authMethod: Login['authMethod'], secrets: Secrets) =>
  (authMethod === 'password' ? secrets.password : secrets.privateKey) !== ''

export function cancelLogin(): void {
  attempts++
  if (current) void disconnectSession(current.session.sessionId)
  stop()
  const { form, secrets } = get()
  set({ ...NO_LOGIN, form: isFromForm() ? { ...form, secrets } : form })
}

/** Whether the form for a new server is waiting behind the login. */
const isFromForm = () => useUIStore.getState().pages.at(-1)?.name === 'new-server'

/** The answer to `hostQuestion`. */
export function trustServer(): void {
  const question = get().hostQuestion
  if (!question) return
  trustHost(question.fingerprint).catch((err) =>
    console.error('could not remember the host key', err),
  )
  current?.link.send({ type: 'host.trust' })
  set({ hostQuestion: null })
}

export function clearForm(): void {
  set({ form: EMPTY_FORM })
}

function follow(session: StoredSession): void {
  save('session', LOGIN_KEY, session)
  // In case this tab is closed right before the login succeeds.
  rememberSession(session)
  const link = new TerminalLink(session.sessionId, {
    onState: (state) => {
      if (state !== 'open') set({ hostQuestion: null }) // Asked again when we are back.
    },
    onMessage: (msg) => {
      if (msg.type === 'host.fingerprint') {
        void askAboutHost(link, msg.fingerprint, Date.now() + msg.expiresInMs)
      } else if (msg.type === 'status') {
        if (msg.status === 'verifying-host') set({ step: 1 })
        if (msg.status === 'authenticating') set({ step: 2, hostQuestion: null })
        if (msg.status === 'ready') succeed()
      }
    },
    onEnd: (reason) => fail(reason),
  })
  current = { session, link }
  link.connect()
}

async function askAboutHost(
  link: TerminalLink,
  fingerprint: HostKeyFingerprint,
  expiresAt: number,
): Promise<void> {
  const decision = await checkHostTrust(fingerprint).catch(
    (): HostTrustDecision => ({ kind: 'unknown' }),
  )
  if (current?.link !== link) return
  if (decision.kind === 'match') return link.send({ type: 'host.trust' })
  const known = decision.kind === 'mismatch' ? decision.known : null
  set({ hostQuestion: { fingerprint, known, expiresAt } })
}

function succeed(): void {
  if (!current) return
  const { signingIn, ...session } = current.session
  stop()
  set({ ...NO_LOGIN, form: isFromForm() ? EMPTY_FORM : get().form })
  useSessionStore.getState().show(session)
  useUIStore.getState().showWorkspace()
  recordLogin(session.login!).catch((err) => console.error('could not save the server', err))
}

function fail(reason: string | null): void {
  const { login } = get()
  if (!login) return
  stop()
  const problem = explainProblem(reason, login)
  // The fields for a password or a key are where that problem gets solved.
  const stage = problem.about && problem.about !== 'address' ? 'secrets' : 'failed'
  set({ stage, problem, hostQuestion: null })
  recordFailedLogin(login, reason).catch((err) => console.error('could not record it', err))
}

function stop(): void {
  if (!current) return
  current.link.close()
  discard('session', LOGIN_KEY)
  forgetSession(current.session.sessionId)
  current = null
}
