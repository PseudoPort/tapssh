import type { Login } from './db'

export interface LoginProblem {
  /** What has to change. When it is null, the same may work the next time. */
  about: 'address' | 'password' | 'key' | 'passphrase' | null
  text: string
}

/** Says in plain words why a login failed, from what the worker or the server had to say. */
export function explainProblem(reason: string | null, login: Login): LoginProblem {
  const message = (reason ?? '').replace(/^(ssh-error|connect-failed): /, '')
  const says = (pattern: RegExp) => pattern.test(message)
  const withKey = login.authMethod === 'privateKey'

  if (says(/needs its passphrase|wrong passphrase/i)) return { about: 'passphrase', text: message }
  if (withKey && says(/privateKey|key format|PKCS#8/i)) {
    const text = message.includes('PKCS#8') ? message : 'TapSSH can’t read this key.'
    return { about: 'key', text }
  }
  if (says(/authentication methods failed|did not accept this password/i)) {
    return withKey
      ? {
          about: 'key',
          text: `The server doesn’t accept this key for ${login.username}. Its public half has to be in ~/.ssh/authorized_keys there.`,
        }
      : {
          about: 'password',
          text: 'The server refused this password. Check it and try again.',
        }
  }
  if (says(/host blocked/i)) {
    return {
      about: 'address',
      text: 'This address is inside a private network. TapSSH only reaches public ones.',
    }
  }
  if (says(/invalid host/i)) {
    return { about: 'address', text: `${login.host} is not an address of a server.` }
  }
  if (says(/did not answer in time|connection (lost|refused)|cannot connect|proxy request/i)) {
    return {
      about: 'address',
      text: `Nothing answers at ${login.host}, port ${login.port}. Check the address, and whether the server is on.`,
    }
  }
  if (says(/^ssh-(end|close)$/)) {
    return { about: null, text: 'The server closed the connection.' }
  }
  if (says(/not confirmed in time/i)) {
    return { about: null, text: 'Nobody confirmed the code in time.' }
  }
  if (says(/rate limit/i)) {
    return {
      about: null,
      text: 'Those were many connections in a short time. Wait a minute, then try again.',
    }
  }
  if (says(/failed to fetch|load failed|networkerror|HTTP \d/i)) {
    return {
      about: null,
      text: 'TapSSH could not be reached. Check your network, then try again.',
    }
  }
  if (!message || says(/^(session expired|grace-expired)$/)) {
    return { about: null, text: 'It took too long, or TapSSH was updated meanwhile.' }
  }
  return { about: null, text: message.replace(/\.?$/, '.') }
}

/** Why a session ended, as a sentence. */
export function explainEnd(reason: string | null, gracePeriod: string): string {
  switch (reason) {
    case 'shell-closed':
      return 'The shell exited.'
    case 'ssh-end':
    case 'ssh-close':
      return 'The server closed the connection.'
    case 'client-disconnect':
      return 'It was disconnected.'
    case 'grace-expired':
      return `Nobody was there for ${gracePeriod}.`
    case null:
    case 'session expired':
      return 'It ran out of time, or TapSSH was updated.'
    default:
      return reason.replace(/^[a-z-]+: /, '').replace(/\.?$/, '.')
  }
}
