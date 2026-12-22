import Dexie, { type EntityTable } from 'dexie'
import type { ConnectionHistoryEntry, KnownHost, ServerProfile } from '@tapssh/shared'

class TapSSHDb extends Dexie {
  profiles!: EntityTable<ServerProfile, 'id'>
  history!: EntityTable<ConnectionHistoryEntry, 'id'>
  knownHosts!: EntityTable<KnownHost, 'id'>

  constructor() {
    super('tapssh')
    this.version(1).stores({
      profiles: 'id, alias, host, lastConnectedAt, updatedAt',
      history: 'id, serverProfileId, connectedAt',
      preferences: 'id',
    })
    // v2 — add knownHosts table for host-key fingerprint trust.
    this.version(2).stores({
      profiles: 'id, alias, host, lastConnectedAt, updatedAt',
      history: 'id, serverProfileId, connectedAt',
      preferences: 'id',
      knownHosts: 'id, host, port, lastSeenAt',
    })
    // v3 — drop preferences, which were stored but never read. The text sizes
    // live in localStorage, where the first paint can read them.
    this.version(3).stores({ preferences: null })
  }
}

export const db = new TapSSHDb()

export type Login = Pick<ServerProfile, 'alias' | 'host' | 'port' | 'username' | 'authMethod'>

const isSameServer = (a: Login, b: Login) =>
  a.host === b.host && a.port === b.port && a.username === b.username

/** Recent servers, newest first, each of them once. */
export async function recentServers(): Promise<ServerProfile[]> {
  const profiles = await db.profiles.orderBy('lastConnectedAt').reverse().toArray()
  const servers: ServerProfile[] = []
  const duplicates: string[] = []
  for (const profile of profiles) {
    const newer = servers.find((s) => isSameServer(s, profile))
    if (newer) {
      newer.alias ??= profile.alias
      duplicates.push(profile.id)
    } else {
      servers.push(profile)
    }
  }
  // Earlier versions added an entry for every attempt.
  if (duplicates.length > 0) {
    await db.profiles.bulkPut(servers)
    await db.profiles.bulkDelete(duplicates)
  }
  return servers
}

/** Remember a server that accepted the login. */
export async function recordLogin(login: Login): Promise<void> {
  const known = (await recentServers()).find((s) => isSameServer(s, login))
  const now = new Date().toISOString()
  const profile: ServerProfile = {
    id: known?.id ?? crypto.randomUUID(),
    saveSecret: false,
    createdAt: known?.createdAt ?? now,
    ...login,
    alias: login.alias ?? known?.alias,
    updatedAt: now,
    lastConnectedAt: now,
  }
  await db.profiles.put(profile)
  await recordHistory(profile.id, 'success')
}

export async function recordFailedLogin(login: Login, errorCode: string | null): Promise<void> {
  const known = (await recentServers()).find((s) => isSameServer(s, login))
  const target = `${login.username}@${login.host}:${login.port}`
  await recordHistory(known?.id ?? target, 'failed', errorCode ?? undefined)
}

async function recordHistory(
  serverProfileId: string,
  status: 'success' | 'failed',
  errorCode?: string,
) {
  await db.history.add({
    id: crypto.randomUUID(),
    serverProfileId,
    connectedAt: new Date().toISOString(),
    status,
    errorCode,
  })
}
