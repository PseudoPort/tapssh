/**
 * Keep the public worker from being used as a way into places that are never a
 * legitimate SSH target: this machine, private networks and cloud metadata.
 *
 * This only judges the address as typed. A public name that resolves to a
 * private address is refused by the Workers runtime itself.
 */

export type HostCheck = { ok: true; host: string } | { ok: false; error: string }

/** On success `host` is the spelling to pass to `connect()`. */
export function checkHost(input: string): HostCheck {
  const typed = input.trim().replace(/^\[(.*)\]$/, '$1')
  // Characters the URL parser below would take as the end of the host.
  if (!typed || /[\s/\\?#@%]/.test(typed)) return { ok: false, error: 'invalid host' }

  const host = normalize(typed.includes(':') ? `[${typed}]` : typed)
  if (!host) return { ok: false, error: 'invalid host' }

  const blocked = host.startsWith('[')
    ? isBlockedIPv6(expandIPv6(host.slice(1, -1)))
    : /^\d+\.\d+\.\d+\.\d+$/.test(host)
      ? isBlockedIPv4(host.split('.').map(Number))
      : isBlockedName(host)
  return blocked ? { ok: false, error: 'host blocked' } : { ok: true, host }
}

/**
 * The URL parser rewrites every spelling of an address to one form, so 0x7f.1,
 * 2130706433 and 127.1 all come out as 127.0.0.1. It misses an address with
 * several dots behind it, so repeat without those until nothing changes.
 */
function normalize(host: string): string | null {
  for (;;) {
    let next: string
    try {
      next = new URL(`http://${host}`).hostname.replace(/\.+$/, '')
    } catch {
      return null
    }
    if (next === host) return host
    host = next
  }
}

function isBlockedName(name: string): boolean {
  return /(^|\.)(localhost|local|internal)$/.test(name)
}

function isBlockedIPv4([a = 0, b = 0]: number[]): boolean {
  return (
    a === 0 || // "this" network
    a === 10 || // private
    a === 127 || // loopback
    a >= 224 || // multicast, reserved, broadcast
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) // private
  )
}

function isBlockedIPv6(groups: number[]): boolean {
  const first = groups[0]!
  if ((first & 0xfe00) === 0xfc00) return true // private (unique local)
  if ((first & 0xff80) === 0xfe80) return true // link-local and site-local
  if ((first & 0xff00) === 0xff00) return true // multicast
  // Forms that carry an IPv4 address: ::a.b.c.d (also :: and ::1),
  // ::ffff:a.b.c.d, NAT64 64:ff9b::a.b.c.d and 6to4 2002:aabb:ccdd::.
  const leadingZeros = groups.slice(0, 5).every((g) => g === 0)
  if (
    (leadingZeros && (groups[5] === 0 || groups[5] === 0xffff)) ||
    (first === 0x64 && groups[1] === 0xff9b)
  ) {
    return isBlockedIPv4(ipv4From(groups[6]!, groups[7]!))
  }
  if (first === 0x2002) return isBlockedIPv4(ipv4From(groups[1]!, groups[2]!))
  return false
}

function ipv4From(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff]
}

/** '::1' → [0, 0, 0, 0, 0, 0, 0, 1]. Expects the URL parser's output. */
function expandIPv6(address: string): number[] {
  const [head = '', tail] = address.split('::')
  const parse = (part: string) => (part ? part.split(':').map((g) => parseInt(g, 16)) : [])
  const start = parse(head)
  if (tail === undefined) return start
  const end = parse(tail)
  return [...start, ...Array(8 - start.length - end.length).fill(0), ...end]
}
