import Dexie, { liveQuery, type EntityTable } from 'dexie'
import { useEffect, useState } from 'react'
import type { ConnectionHistoryEntry, KnownHost, ServerProfile } from '@tapssh/shared'
import { pickBuilding, type Building } from './buildings'

export interface Server extends ServerProfile {
  /** Missing for one that was saved before there were any. See `tidyServers()`. */
  building?: Building
}

class TapSSHDb extends Dexie {
  profiles!: EntityTable<Server, 'id'>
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

type Address = Pick<Login, 'host' | 'port' | 'username'>

/** `user@host:port`, which tells servers apart. */
export const targetOf = ({ username, host, port }: Address) => `${username}@${host}:${port}`

export const nameOf = (server: Login) => server.alias || `${server.username}@${server.host}`

/** Newest first. */
const readServers = () => db.profiles.orderBy('lastConnectedAt').reverse().toArray()

/** What a query finds, again after every change to the database. undefined until it's there. */
export function useLive<T>(query: () => Promise<T>): T | undefined {
  const [found, setFound] = useState<T>()
  useEffect(() => {
    const subscription = liveQuery(query).subscribe({
      next: setFound,
      error: (err) => console.error('could not read the database', err),
    })
    return () => subscription.unsubscribe()
    // The query is the same one every time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return found
}

export const useServers = () => useLive(readServers)

/** Run once at the start: earlier versions saved servers twice, and without a building. */
export async function tidyServers(): Promise<void> {
  await db.transaction('rw', db.profiles, async () => {
    const kept: Server[] = []
    for (const server of await readServers()) {
      const newer = kept.find((other) => targetOf(other) === targetOf(server))
      if (newer) {
        newer.alias ||= server.alias
        await db.profiles.delete(server.id)
      } else {
        kept.push(server)
      }
    }
    for (const server of kept) {
      server.building ??= pickBuilding(kept.map((other) => other.building))
    }
    await db.profiles.bulkPut(kept)
  })
}

/** Remember a server that accepted the login. */
export async function recordLogin(login: Login): Promise<void> {
  const servers = await readServers()
  const known = servers.find((server) => targetOf(server) === targetOf(login))
  const now = new Date().toISOString()
  const server: Server = {
    id: known?.id ?? crypto.randomUUID(),
    saveSecret: false,
    createdAt: known?.createdAt ?? now,
    building: known?.building ?? pickBuilding(servers.map((other) => other.building)),
    ...login,
    alias: login.alias ?? known?.alias,
    updatedAt: now,
    lastConnectedAt: now,
  }
  await db.profiles.put(server)
  await recordHistory(server.id, 'success')
}

export async function recordFailedLogin(login: Login, errorCode: string | null): Promise<void> {
  const known = (await readServers()).find((server) => targetOf(server) === targetOf(login))
  await recordHistory(known?.id ?? targetOf(login), 'failed', errorCode ?? undefined)
}

/** Gives a saved server another name or address. */
export async function changeServer(server: Server, changes: Login): Promise<void> {
  await db.transaction('rw', db.profiles, async () => {
    // It may now be the same as another one.
    const same = (other: Server) => other.id !== server.id && targetOf(other) === targetOf(changes)
    await db.profiles.filter(same).delete()
    await db.profiles.put({ ...server, ...changes, updatedAt: new Date().toISOString() })
  })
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
