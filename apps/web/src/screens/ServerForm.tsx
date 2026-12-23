import { useId, useState, type FormEvent } from 'react'
import { Button } from '../components/Button'
import { NO_HELP, Problem, Segments, TextField } from '../components/Field'
import { Card, Page } from '../components/Layer'
import { findMissing, readSecrets, SecretFields, UsernameHint } from '../components/SecretFields'
import { DEFAULT_PORT, formatAddress, parseAddress } from '../lib/address'
import { changeServer, type Login, type Server } from '../lib/db'
import { useDevice, useLayout } from '../lib/layout'
import type { LoginProblem } from '../lib/login-problems'
import { signIn, useLoginStore } from '../store/login'
import { ask, note } from '../store/questions'
import { useUIStore } from '../store/ui'

const AUTH_METHODS: { value: Login['authMethod']; label: string }[] = [
  { value: 'password', label: 'Password' },
  { value: 'privateKey', label: 'Private key' },
]

/** Where a server is, and who signs in there. */
interface AddressForm {
  /** As typed: an address or a whole ssh command. */
  address: string
  username: string
  host: string
  port: string
}

export function NewServerPage() {
  const closePage = useUIStore((s) => s.closePage)
  const form = useLoginStore((s) => s.form)
  const setForm = useLoginStore((s) => s.setForm)
  const setFormSecrets = useLoginStore((s) => s.setFormSecrets)
  const device = useDevice()
  const desktop = useLayout() === 'desktop'
  const id = useId()
  const [problem, setProblem] = useState<LoginProblem | null>(null)

  function connect(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault()
    const { authMethod, alias } = form
    const complaint = findComplaint(form)
    if (complaint) return setProblem({ about: 'address', text: complaint })
    const secrets = readSecrets(ev.currentTarget, form.secrets)
    const missing = findMissing(authMethod, secrets)
    if (missing) return setProblem(missing)
    void signIn({ ...toLogin(form), alias: alias.trim() || undefined, authMethod }, secrets)
  }

  return (
    <Page
      title="New server"
      sticky
      onClose={closePage}
      footer={
        <>
          <Button type="submit" form={id} tone="yellow" className="min-h-[58px] w-full text-xl">
            Connect
          </Button>
          <p className={`mt-2 text-center text-[15px] ${desktop ? 'text-brown' : 'on-water'}`}>
            Saved {device === 'phone' ? 'on this phone' : 'in this browser'}: name and address only.
          </p>
        </>
      }
    >
      <Card>
        <form id={id} className="space-y-4" onSubmit={connect} noValidate>
          <AddressFields
            value={form}
            problem={problem?.about === 'address' ? problem.text : null}
            onChange={(address) => {
              setProblem(null)
              setForm(address)
            }}
          />
          <AuthMethod
            value={form.authMethod}
            onChange={(authMethod) => {
              setProblem(null)
              setForm({ authMethod })
            }}
          />
          <UsernameHint login={toLogin(form)} />
          <SecretFields
            authMethod={form.authMethod}
            secrets={form.secrets}
            problem={problem}
            onChange={(changes) => {
              setProblem(null)
              setFormSecrets(changes)
            }}
          />
          <TextField
            label="Name, if you like"
            autoComplete="off"
            enterKeyHint="go"
            maxLength={60}
            value={form.alias}
            onChange={(alias) => setForm({ alias })}
          />
        </form>
      </Card>
    </Page>
  )
}

export function ChangeServerPage({ server }: { server: Server }) {
  const closePage = useUIStore((s) => s.closePage)
  const id = useId()
  const [form, setForm] = useState<AddressForm>(() => ({
    address: formatAddress(server),
    username: server.username,
    host: server.host,
    port: String(server.port),
  }))
  const [alias, setAlias] = useState(server.alias ?? '')
  const [authMethod, setAuthMethod] = useState(server.authMethod)
  const [problem, setProblem] = useState<string | null>(null)

  const login: Login = { ...toLogin(form), alias: alias.trim() || undefined, authMethod }
  const changed = (Object.keys(login) as (keyof Login)[]).some((key) => login[key] !== server[key])

  async function save(ev: FormEvent) {
    ev.preventDefault()
    const complaint = findComplaint(form)
    if (complaint) return setProblem(complaint)
    if (changed) {
      await changeServer(server, login)
      note('Saved')
    }
    closePage()
  }

  async function close() {
    if (!changed || (await ask({ title: 'Discard your changes?', yes: 'Discard', danger: true }))) {
      closePage()
    }
  }

  return (
    <Page
      title="Change server"
      sticky
      onClose={() => void close()}
      footer={
        <Button type="submit" form={id} tone="yellow" className="min-h-[58px] w-full text-xl">
          Save
        </Button>
      }
    >
      <Card>
        <form id={id} className="space-y-4" onSubmit={(ev) => void save(ev)} noValidate>
          <TextField
            label="Name, if you like"
            autoComplete="off"
            maxLength={60}
            value={alias}
            onChange={setAlias}
          />
          <AddressFields
            value={form}
            problem={problem}
            onChange={(address) => {
              setProblem(null)
              setForm(address)
            }}
          />
          <AuthMethod value={authMethod} onChange={setAuthMethod} />
        </form>
      </Card>
    </Page>
  )
}

function AuthMethod({
  value,
  onChange,
}: {
  value: Login['authMethod']
  onChange: (value: Login['authMethod']) => void
}) {
  return (
    <div>
      <p className="mb-1 text-[15px] font-extrabold">Sign in with</p>
      <Segments label="Sign in with" options={AUTH_METHODS} value={value} onChange={onChange} />
    </div>
  )
}

/** One field for all of it, and what TapSSH understood below, which can be changed as well. */
function AddressFields({
  value,
  problem,
  onChange,
}: {
  value: AddressForm
  problem: string | null
  onChange: (value: AddressForm) => void
}) {
  const parts = [
    { key: 'username', label: 'User', className: 'flex-[5]', placeholder: '' },
    { key: 'host', label: 'Host', className: 'flex-[8]', placeholder: '' },
    { key: 'port', label: 'Port', className: 'flex-[3.6]', placeholder: String(DEFAULT_PORT) },
  ] as const
  return (
    <div>
      <TextField
        label="Address or ssh command"
        mono
        placeholder="root@203.0.113.10"
        inputMode="url"
        autoComplete="off"
        {...NO_HELP}
        value={value.address}
        onChange={(address) => onChange({ address, ...parseAddress(address) })}
        aria-invalid={problem ? true : undefined}
      />
      <div className="mt-2 flex gap-2">
        {parts.map(({ key, label, className, placeholder }) => (
          <label key={key} className={`min-w-0 text-[13px] text-brown ${className}`}>
            <span className="ml-1">{label}</span>
            <input
              className="well block h-[42px] w-full px-2.5 font-mono text-[14px] font-normal text-ink placeholder:text-brown/60"
              inputMode={key === 'port' ? 'numeric' : key === 'host' ? 'url' : undefined}
              autoComplete="off"
              {...NO_HELP}
              placeholder={placeholder}
              value={value[key]}
              onChange={(ev) => {
                const next = { ...value, [key]: ev.target.value.trim() }
                onChange({ ...next, address: formatAddress(next) })
              }}
            />
          </label>
        ))}
      </div>
      {problem && <Problem>{problem}</Problem>}
    </div>
  )
}

function toLogin({ username, host, port }: AddressForm): Pick<Login, 'username' | 'host' | 'port'> {
  return { username, host, port: port === '' ? DEFAULT_PORT : Number(port) }
}

function findComplaint(form: AddressForm): string | null {
  const { username, host, port } = toLogin(form)
  if (!host) return 'Type the address of your server, for example root@203.0.113.10.'
  if (!username) return `Who signs in there? Type it as root@${host}.`
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return 'The port is a number from 1 to 65535.'
  }
  return null
}
