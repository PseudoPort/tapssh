/**
 * What people copy from their hosting provider: `root@host`, `host:2222`,
 * `ssh -p 2222 deploy@host` or `ssh://deploy@host:2222`.
 */

export interface Address {
  username: string
  host: string
  /** As typed. Empty when it isn't mentioned. */
  port: string
}

export const DEFAULT_PORT = 22

/** Options of ssh that are followed by a value of their own. */
const WITH_VALUE = /^-[BbcDEeFIiJLlmOoPpQRSWw]$/

export function parseAddress(text: string): Address {
  const address: Address = { username: '', host: '', port: '' }
  const words = text.trim().split(/\s+/)
  if (/(^|\/)ssh$/.test(words[0]!)) words.shift()

  let destination: string | undefined
  while (words.length > 0) {
    const word = words.shift()!
    if (!word.startsWith('-')) {
      // Options may come after it as well. Another word is a command for the server.
      if (destination !== undefined) break
      destination = word
      continue
    }
    // `-p2222` is the same as `-p 2222`.
    const value = WITH_VALUE.test(word) ? (words.shift() ?? '') : word.slice(2)
    const letter = word.slice(0, 2)
    if (letter === '-p') address.port = value
    if (letter === '-l') address.username = value
    const option = letter === '-o' && /^(port|user)[= ](.+)$/i.exec(value)
    if (option) address[option[1]!.toLowerCase() === 'port' ? 'port' : 'username'] = option[2]!
  }
  return destination === undefined ? address : readDestination(destination, address)
}

function readDestination(word: string, { username, port }: Address): Address {
  const rest = word.replace(/^(ssh|sftp):\/\//i, '').replace(/\/.*$/, '')
  const at = rest.lastIndexOf('@')
  if (at !== -1) username = rest.slice(0, at)
  const place = rest.slice(at + 1)
  const [, bracketed, single, ownPort] = /^(?:\[([^\]]*)\]?|([^:]*))(?::(\d*))?$/.exec(place) ?? []
  // An IPv6 address without brackets has colons of its own, and no port.
  const host = bracketed ?? single ?? place
  return { username, host, port: ownPort || port }
}

/** The short form. The usual port goes without saying. */
export function formatAddress({
  username,
  host,
  port,
}: {
  username: string
  host: string
  port: string | number
}): string {
  const place = host.includes(':') ? `[${host}]` : host
  const end = port && Number(port) !== DEFAULT_PORT ? `:${port}` : ''
  return `${username ? `${username}@` : ''}${end ? place : host}${end}`
}
