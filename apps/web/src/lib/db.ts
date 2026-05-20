import Dexie, { type EntityTable } from 'dexie'
import type {
  ConnectionHistoryEntry,
  KnownHost,
  ServerProfile,
  UserPreferences,
} from '@tapssh/shared'
import { DEFAULT_PREFERENCES } from '@tapssh/shared'

export interface PreferencesRow extends UserPreferences {
  id: 'singleton'
}

class TapSSHDb extends Dexie {
  profiles!: EntityTable<ServerProfile, 'id'>
  history!: EntityTable<ConnectionHistoryEntry, 'id'>
  preferences!: EntityTable<PreferencesRow, 'id'>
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
  }
}

export const db = new TapSSHDb()

export async function initDb() {
  await db.open()
  const existing = await db.preferences.get('singleton')
  if (!existing) {
    await db.preferences.put({ id: 'singleton', ...DEFAULT_PREFERENCES })
  }
}

export async function getPreferences(): Promise<UserPreferences> {
  const row = await db.preferences.get('singleton')
  if (!row) return DEFAULT_PREFERENCES
  const { id: _id, ...prefs } = row
  return prefs
}

export async function recordHistory(
  serverProfileId: string,
  status: 'success' | 'failed',
  errorCode?: string,
) {
  const id = crypto.randomUUID()
  await db.history.add({
    id,
    serverProfileId,
    connectedAt: new Date().toISOString(),
    status,
    errorCode,
  })
  return id
}
