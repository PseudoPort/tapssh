import { useEffect, useState, type FormEvent } from 'react'
import { db, nameOf, targetOf, type Login } from '../lib/db'
import { formatAddress } from '../lib/address'
import { copyText } from '../lib/clipboard'
import { formatDay } from '../lib/format'
import { useDevice, useLayout } from '../lib/layout'
import {
  cancelLogin,
  signIn,
  tryAgain,
  trustServer,
  useLoginStore,
  type HostQuestion,
} from '../store/login'
import { useUIStore } from '../store/ui'
import { Button } from './Button'
import { Problem } from './Field'
import { Icon } from './Icon'
import { Sheet } from './Layer'
import { Picture } from './Picture'
import { findMissing, readSecrets, SecretFields, UsernameHint } from './SecretFields'

/** Everything between a tap on a server and its terminal. */
export function LoginSheet() {
  const login = useLoginStore((s) => s.login)
  const stage = useLoginStore((s) => s.stage)
  const hostQuestion = useLoginStore((s) => s.hostQuestion)
  if (!login) return null

  const name = nameOf(login)
  const { username, host, port } = login
  const who = port === 22 ? `${username}@${host}` : `${username}@${host}, port ${port}`
  // The same sheet all the time, with other contents.
  const contents = hostQuestion
    ? {
        title: hostQuestion.known
          ? 'This server is not the one you trusted'
          : 'First time on this server',
        picture: <Picture name={hostQuestion.known ? 'sign-storm' : 'sign-shield'} width={56} />,
        children: <Identity {...hostQuestion} authMethod={login.authMethod} />,
        footer: <IdentityAnswers changed={hostQuestion.known !== null} />,
      }
    : stage === 'secrets'
      ? { title: `Sign in to ${name}`, sub: who, children: <AskSecrets login={login} /> }
      : { title: `Connecting to ${name}`, sub: who, children: <Progress login={login} /> }
  return <Sheet sticky onClose={cancelLogin} {...contents} />
}

function AskSecrets({ login }: { login: Login }) {
  const secrets = useLoginStore((s) => s.secrets)
  const setSecrets = useLoginStore((s) => s.setSecrets)
  const problem = useLoginStore((s) => s.problem)
  const device = useDevice()

  function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault()
    const typed = readSecrets(ev.currentTarget, secrets)
    const missing = findMissing(login.authMethod, typed)
    if (missing) useLoginStore.setState({ problem: missing })
    else void signIn(login, typed)
  }

  return (
    <form className="space-y-4" onSubmit={submit} noValidate>
      <UsernameHint login={login} />
      <SecretFields
        authMethod={login.authMethod}
        secrets={secrets}
        onChange={(changes) => {
          setSecrets(changes)
          useLoginStore.setState({ problem: null })
        }}
        problem={problem}
        autoFocus
      />
      {login.authMethod === 'password' && !problem && (
        <p className="flex items-center gap-2 text-[15px] text-brown">
          <Icon name="key" size={18} />
          Your {device} can fill in a saved password
        </p>
      )}
      <div className="flex gap-2.5">
        <Button onClick={cancelLogin}>Cancel</Button>
        <Button type="submit" tone="yellow" className="min-w-0 flex-1">
          {problem ? 'Try again' : 'Connect'}
        </Button>
      </div>
    </form>
  )
}

const STEPS = [
  { doing: 'Looking for the server', done: 'Server found' },
  { doing: 'Checking its identity', done: 'Identity checked' },
  { doing: 'Signing in', done: 'Signed in' },
]

function Progress({ login }: { login: Login }) {
  const step = useLoginStore((s) => s.step)
  const failed = useLoginStore((s) => s.stage === 'failed')
  const problem = useLoginStore((s) => s.problem)
  const state = (i: number) => (i < step ? 'done' : i > step ? 'next' : failed ? 'failed' : 'now')
  return (
    <>
      <ol className="mb-5 space-y-3.5">
        {STEPS.map(({ doing, done }, i) => (
          <li
            key={doing}
            aria-current={i === step ? 'step' : undefined}
            className={`flex items-center gap-3 text-[17px] ${i > step ? 'text-brown' : 'font-extrabold'}`}
          >
            <StepSign state={state(i)} />
            {i < step ? done : doing}
          </li>
        ))}
      </ol>
      {failed ? (
        <>
          <Problem>{problem?.text}</Problem>
          <div className="mt-4 space-y-2.5">
            <Button tone="yellow" className="w-full" onClick={tryAgain} data-autofocus>
              Try again
            </Button>
            <div className="flex gap-2.5">
              {problem?.about === 'address' && (
                <Button className="min-w-0 flex-1" onClick={() => void changeAddress(login)}>
                  Change address
                </Button>
              )}
              <Button className="min-w-0 flex-1" onClick={cancelLogin}>
                Cancel
              </Button>
            </div>
          </div>
        </>
      ) : (
        <Button className="w-full" onClick={cancelLogin}>
          Cancel
        </Button>
      )}
    </>
  )
}

function StepSign({ state }: { state: 'done' | 'now' | 'next' | 'failed' }) {
  const LOOKS = {
    done: 'border-ink bg-[#4caf5d] text-white',
    now: 'border-ink bg-gold',
    next: 'border-sand',
    failed: 'border-ink bg-[#e5484d] text-white',
  }
  return (
    <span
      className={`flex size-[30px] shrink-0 items-center justify-center rounded-full border-[2.5px] ${LOOKS[state]}`}
    >
      {state === 'done' && <Icon name="check" size={17} weight={4} />}
      {state === 'failed' && <Icon name="x" size={15} weight={4} />}
      {state === 'now' && <span className="dots" />}
    </span>
  )
}

/** Back to where the address was typed, or to where it can be changed. */
async function changeAddress(login: Login): Promise<void> {
  const { openPage, pages } = useUIStore.getState()
  const target = targetOf(login)
  cancelLogin()
  if (pages.at(-1)?.name === 'new-server') return
  const server = await db.profiles.filter((server) => targetOf(server) === target).first()
  if (server) return openPage({ name: 'change-server', server })
  const { username, host, port, alias = '', authMethod } = login
  const address = formatAddress(login)
  useLoginStore
    .getState()
    .setForm({ address, username, host, port: String(port), alias, authMethod })
  openPage({ name: 'new-server' })
}

/** Asks whether it is the right server, by the code that only that one has. */
function Identity({
  fingerprint,
  known,
  expiresAt,
  authMethod,
}: HostQuestion & Pick<Login, 'authMethod'>) {
  const [open, setOpen] = useState<'help' | 'details' | null>(null)
  const toggle = (part: 'help' | 'details') => setOpen(open === part ? null : part)
  const code = inGroups(fingerprint.openssh)

  return (
    <>
      {known ? (
        <>
          <p className="leading-snug">
            Either it was reinstalled, or someone is pretending to be it. Your{' '}
            {authMethod === 'password' ? 'password was not sent to it' : 'key was not used there'}.
          </p>
          <Code label={`Trusted on ${formatDay(new Date(known.trustedAt))}`}>
            {inGroups(known.openssh)}
          </Code>
          <Code label="Today" wrong>
            {code}
          </Code>
        </>
      ) : (
        <>
          <p className="leading-snug">
            Compare this code with the one from your hosting provider. If they match, nobody is
            listening in between.
          </p>
          <div className="mt-3 flex gap-2">
            <p className="well min-w-0 flex-1 px-4 pt-3 pb-3.5 font-mono text-[15px] leading-normal font-normal">
              {code}
            </p>
            {/* A normal button is all corners at this width. */}
            <button
              type="button"
              className="key h-auto w-[54px] shrink-0"
              aria-label="Copy the code"
              title="Copy the code"
              onClick={() => void copyText(fingerprint.openssh)}
            >
              <Icon name="copy" size={20} weight={3.2} />
            </button>
          </div>
        </>
      )}
      <div className="flex justify-between">
        <Disclosure icon="help" open={open === 'help'} onClick={() => toggle('help')}>
          Where do I find it?
        </Disclosure>
        <Disclosure open={open === 'details'} onClick={() => toggle('details')}>
          Details
        </Disclosure>
      </div>
      {open === 'help' && (
        <p className="mb-2 text-[15px] leading-snug">
          Many providers show it as “SSH fingerprint” or “host key”. Otherwise open the web console
          of your server there, and run this:
          <code className="mt-1.5 block font-mono text-[13px] font-normal break-all">
            ssh-keygen -lf {keyFile(fingerprint.algorithm)}
          </code>
        </p>
      )}
      {open === 'details' && (
        <dl className="mb-2 text-[15px] leading-snug">
          <dt className="inline text-brown">Server: </dt>
          <dd className="inline break-all">{fingerprint.hostId}</dd>
          <br />
          <dt className="inline text-brown">Kind of key: </dt>
          <dd className="inline">{fingerprint.algorithm}</dd>
          <dt className="mt-1 text-brown">The same code, written the other way</dt>
          <dd className="font-mono text-[13px] font-normal break-all">
            {fingerprint.sha256Colons}
          </dd>
        </dl>
      )}
      <Countdown until={expiresAt} />
    </>
  )
}

function IdentityAnswers({ changed }: { changed: boolean }) {
  const landscape = useLayout() === 'landscape'
  return (
    <div className={`flex gap-2.5 ${landscape ? 'flex-row-reverse *:flex-auto' : 'flex-col'}`}>
      {changed ? (
        <>
          <Button tone="night" onClick={cancelLogin}>
            Stop here
          </Button>
          <Button className="text-rust" onClick={trustServer}>
            I reinstalled it, trust the new code
          </Button>
        </>
      ) : (
        <>
          <Button tone="yellow" onClick={trustServer}>
            It matches, continue
          </Button>
          <Button onClick={cancelLogin}>Cancel</Button>
        </>
      )}
    </div>
  )
}

function Code({ label, wrong, children }: { label: string; wrong?: boolean; children: string }) {
  return (
    <div className="mt-3">
      <p className="mb-1 text-[15px] text-brown">{label}</p>
      <p
        className={`well px-4 pt-2.5 pb-3 font-mono text-[14px] leading-normal font-normal ${wrong ? 'well-wrong' : ''}`}
      >
        {children}
      </p>
    </div>
  )
}

function Disclosure({
  icon,
  open,
  onClick,
  children,
}: {
  icon?: 'help'
  open: boolean
  onClick: () => void
  children: string
}) {
  return (
    <button
      type="button"
      className="plain gap-1.5 px-1 text-[15px] font-extrabold"
      aria-expanded={open}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={20} />}
      {children}
      {!icon && <Icon name="down" size={16} className={open ? 'rotate-180' : ''} />}
    </button>
  )
}

/** The server waits for an answer, but not for long. */
function Countdown({ until }: { until: number }) {
  const [start] = useState(Date.now)
  const [now, setNow] = useState(start)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  const left = Math.max(0, until - now)
  const seconds = Math.ceil(left / 1000)
  return (
    <div className="mt-1">
      <div className="h-2.5 overflow-hidden rounded-full bg-sand/50">
        <div
          className="h-full rounded-full bg-ink transition-[width] duration-500 ease-linear"
          style={{ width: `${(100 * left) / Math.max(1, until - start)}%` }}
        />
      </div>
      <p className="mt-1 text-sm text-brown">
        Waiting {seconds} more second{seconds === 1 ? '' : 's'} for your answer
      </p>
    </div>
  )
}

/** 'SHA256: k3Vt 9QpL …', which is easier to compare than one long word. */
function inGroups(openssh: string): string {
  const [name, code] = openssh.split(':')
  return `${name}: ${code!.match(/.{1,4}/g)!.join(' ')}`
}

function keyFile(algorithm: string): string {
  const kind = /rsa/.test(algorithm) ? 'rsa' : /ecdsa/.test(algorithm) ? 'ecdsa' : 'ed25519'
  return `/etc/ssh/ssh_host_${kind}_key.pub`
}
