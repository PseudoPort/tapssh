import { useRef, useState } from 'react'
import { targetOf, type Login } from '../lib/db'
import { formatBytes } from '../lib/format'
import type { LoginProblem } from '../lib/login-problems'
import { isComplete, type Secrets } from '../store/login'
import { Button } from './Button'
import { PasswordField, Problem } from './Field'
import { Icon } from './Icon'

/** No key is anywhere near this size. */
const MAX_KEY_BYTES = 64 * 1024

interface SecretFieldsProps {
  authMethod: Login['authMethod']
  secrets: Secrets
  onChange: (changes: Partial<Secrets>) => void
  /** Only what is wrong with one of these fields. */
  problem: LoginProblem | null
  /** For the first field. */
  autoFocus?: boolean
}

/**
 * What the form contains. The browser may have filled in a password without
 * telling the page about it.
 */
export function readSecrets(form: HTMLFormElement, secrets: Secrets): Secrets {
  const password = new FormData(form).get('password')
  return typeof password === 'string' ? { ...secrets, password } : secrets
}

export function findMissing(
  authMethod: Login['authMethod'],
  secrets: Secrets,
): LoginProblem | null {
  if (isComplete(authMethod, secrets)) return null
  return authMethod === 'password'
    ? { about: 'password', text: 'Type the password first.' }
    : { about: 'key', text: 'Choose the file of your key, or paste it.' }
}

/** For the password, or for a key and its passphrase. */
export function SecretFields({
  authMethod,
  secrets,
  onChange,
  problem,
  autoFocus,
}: SecretFieldsProps) {
  const problemWith = (field: LoginProblem['about']) =>
    problem?.about === field ? problem.text : null

  if (authMethod === 'password') {
    return (
      <PasswordField
        label="Password"
        name="password"
        autoComplete="current-password"
        enterKeyHint="go"
        value={secrets.password}
        onChange={(password) => onChange({ password })}
        problem={problemWith('password')}
        autoFocus={autoFocus}
        data-autofocus={autoFocus || undefined}
      />
    )
  }
  return (
    <div className="space-y-4">
      <KeyPicker secrets={secrets} onChange={onChange} problem={problemWith('key')} />
      <PasswordField
        label="Passphrase, if the key has one"
        name="passphrase"
        autoComplete="off"
        enterKeyHint="go"
        value={secrets.passphrase}
        onChange={(passphrase) => onChange({ passphrase })}
        problem={problemWith('passphrase')}
        autoFocus={problem?.about === 'passphrase'}
      />
    </div>
  )
}

function KeyPicker({
  secrets: { privateKey, keyName },
  onChange,
  problem,
}: {
  secrets: Secrets
  onChange: (changes: Partial<Secrets>) => void
  problem: string | null
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [refused, setRefused] = useState<string | null>(null)
  /** Some browsers don't let a page read the clipboard. */
  const [typing, setTyping] = useState(false)

  function take(text: string, name: string) {
    const complaint = findComplaint(text)
    setRefused(complaint)
    if (!complaint) onChange({ privateKey: text, keyName: name })
  }

  async function chooseFile(file: File | undefined) {
    if (!file) return
    setTyping(false)
    if (file.size > MAX_KEY_BYTES) return setRefused('This file is too big for a key.')
    // Can take a while, for a file from the cloud for example.
    const text = await file.text().catch(() => null)
    if (text === null) return setRefused('This file can’t be read.')
    take(text, file.name)
  }

  async function paste() {
    try {
      const text = await navigator.clipboard.readText()
      setTyping(false)
      take(text, '')
    } catch {
      setTyping(true)
    }
  }

  const complaint = refused ?? problem
  return (
    <div>
      <div className="flex gap-2.5">
        <Button icon="file" className="min-w-0 flex-1" onClick={() => fileInput.current!.click()}>
          Choose file
        </Button>
        <Button icon="paste" onClick={() => void paste()}>
          Paste
        </Button>
      </div>
      <input
        ref={fileInput}
        type="file"
        aria-label="Key file"
        className="hidden"
        onChange={(ev) => {
          void chooseFile(ev.target.files?.[0])
          ev.target.value = ''
        }}
      />
      {typing && (
        <label className="mt-3 block text-[15px] font-extrabold">
          Paste the key here
          <textarea
            className="well mt-1 block h-32 w-full resize-none px-4 py-3 font-mono text-[13px] font-normal"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            value={privateKey}
            onChange={(ev) => {
              setRefused(ev.target.value && findComplaint(ev.target.value))
              onChange({ privateKey: ev.target.value, keyName: '' })
            }}
          />
        </label>
      )}
      {complaint ? (
        <Problem>{complaint}</Problem>
      ) : (
        privateKey && (
          <p role="status" className="mt-2.5 flex items-center gap-2 font-extrabold text-leaf">
            <Icon name="check" size={20} weight={3.6} />
            {keyName || 'The key'} is ready, {formatBytes(new Blob([privateKey]).size)}
          </p>
        )
      )}
    </div>
  )
}

/** Only what is certain. The worker has the last word on everything else. */
function findComplaint(text: string): string | null {
  if (!text.trim()) return 'There is nothing in it.'
  if (/^\s*(ssh-|ecdsa-|sk-|---- BEGIN SSH2 PUBLIC)/.test(text)) {
    return 'This is the public half of a key. TapSSH needs the other file, without .pub at the end.'
  }
  return null
}

/**
 * Tells a password manager whose password this is. All servers share the
 * address of this page, so the name has to tell them apart.
 */
export function UsernameHint({ login }: { login: Pick<Login, 'host' | 'port' | 'username'> }) {
  return (
    <input
      type="text"
      name="username"
      autoComplete="username"
      className="sr-only"
      tabIndex={-1}
      aria-hidden
      readOnly
      value={targetOf(login)}
    />
  )
}
