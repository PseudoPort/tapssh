import type { HostKeyFingerprint, KnownHost } from '@tapssh/shared'
import { db } from './db'

export type HostTrustDecision =
  | { kind: 'unknown' }
  | { kind: 'match'; known: KnownHost }
  | { kind: 'mismatch'; known: KnownHost }

export async function checkHostTrust(
  fp: HostKeyFingerprint,
): Promise<HostTrustDecision> {
  const known = await db.knownHosts.get(fp.hostId)
  if (!known) return { kind: 'unknown' }
  if (known.sha256 === fp.sha256 && known.algorithm === fp.algorithm) {
    // Touch lastSeenAt asynchronously; no need to block handshake.
    void db.knownHosts.update(fp.hostId, { lastSeenAt: new Date().toISOString() })
    return { kind: 'match', known }
  }
  return { kind: 'mismatch', known }
}

export async function trustHost(fp: HostKeyFingerprint): Promise<void> {
  const [host, portRaw] = splitHostId(fp.hostId)
  const now = new Date().toISOString()
  await db.knownHosts.put({
    id: fp.hostId,
    host,
    port: Number(portRaw) || 22,
    algorithm: fp.algorithm,
    sha256: fp.sha256,
    openssh: fp.openssh,
    trustedAt: now,
    lastSeenAt: now,
  })
}

export function splitHostId(hostId: string): [host: string, port: string] {
  const idx = hostId.lastIndexOf(':')
  if (idx === -1) return [hostId, '22']
  return [hostId.slice(0, idx), hostId.slice(idx + 1)]
}
