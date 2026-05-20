/**
 * TapSSH WebSocket message protocol.
 *
 * Browser ⇄ Cloudflare Worker (Durable Object SSHSession).
 * All payloads are JSON. Binary terminal data is base64-encoded.
 *
 * This file is the contract. Worker and web import from `@tapssh/shared`.
 */

// ───────── Connection / session metadata ─────────

export interface CreateSessionRequest {
  /** Hostname or IPv4/IPv6 of the SSH target. */
  host: string
  /** TCP port. Default 22. */
  port: number
  /** SSH username. */
  username: string
  /** Optional password (used only at connect time, never persisted server-side). */
  password?: string
  /** Optional private key contents (PEM/OpenSSH). */
  privateKey?: string
  /** Optional passphrase for privateKey. */
  passphrase?: string
  /**
   * Grace period in ms during which the SSH connection survives WS detach.
   * Default 60000 (1 minute) at the worker. MVP UI does not expose this yet.
   */
  graceMs?: number
}

export interface CreateSessionResponse {
  ok: true
  sessionId: string
  graceMs: number
}

export interface CreateSessionError {
  ok: false
  error: string
  code?: string
}

export type SessionStatus =
  | 'connecting'
  | 'verifying-host'
  | 'authenticating'
  | 'ready'
  | 'closed'

// ───────── Host key trust ─────────

/**
 * Host key fingerprint payload that the worker sends to the client during the
 * SSH handshake. The client must respond with `host.trust` or `host.reject`
 * within `expiresInMs`, otherwise the SSH connection is aborted.
 */
export interface HostKeyFingerprint {
  /** Server-side host id used as the lookup key in IndexedDB. `host:port`. */
  hostId: string
  /** ssh2 reports algo names like 'ssh-ed25519', 'ssh-rsa', 'ecdsa-sha2-nistp256'. */
  algorithm: string
  /** Hex of SHA-256 hash of the host public key, no separators. */
  sha256: string
  /**
   * Pretty SHA-256 with colons every 2 chars, common UI format:
   * 'ab:cd:ef:…:00'.
   */
  sha256Colons: string
  /** OpenSSH-style fingerprint: 'SHA256:<base64-no-padding>'. */
  openssh: string
}

// ───────── Client → server messages ─────────

export type ClientMessage =
  | { type: 'shell.start'; rows: number; cols: number }
  | { type: 'terminal.input'; data: string /* base64 */ }
  | { type: 'terminal.resize'; rows: number; cols: number }
  | {
      type: 'sftp.list'
      requestId: string
      path: string
    }
  | {
      type: 'sftp.read'
      requestId: string
      path: string
      encoding?: 'utf8' | 'base64'
    }
  | {
      type: 'sftp.write'
      requestId: string
      path: string
      content: string
      encoding?: 'utf8' | 'base64'
    }
  | { type: 'sftp.rename'; requestId: string; from: string; to: string }
  | { type: 'sftp.posixRename'; requestId: string; from: string; to: string }
  | { type: 'sftp.unlink'; requestId: string; path: string }
  | { type: 'sftp.mkdir'; requestId: string; path: string }
  | { type: 'sftp.rmdir'; requestId: string; path: string }
  | { type: 'sftp.stat'; requestId: string; path: string }
  | { type: 'ping' }
  | { type: 'host.trust' }
  | { type: 'host.reject' }
  | { type: 'disconnect' }

// ───────── Server → client messages ─────────

export interface SftpEntry {
  name: string
  longname: string
  size?: number
  mode?: number
  mtime?: number
}

export interface SftpStat {
  size?: number
  mode?: number
  mtime?: number
  atime?: number
  isDirectory: boolean | null
}

export type ServerMessage =
  | { type: 'status'; status: SessionStatus; reason?: string }
  | { type: 'host.fingerprint'; fingerprint: HostKeyFingerprint; expiresInMs: number }
  | { type: 'terminal.opened'; rows: number; cols: number }
  | { type: 'terminal.output'; data: string /* base64 */ }
  | { type: 'terminal.close'; code: number; signal?: string }
  | { type: 'resumed'; frames: number }
  | { type: 'pong' }
  | {
      type: 'sftp.result'
      requestId: string
      ok: true
      op: 'list'
      path: string
      entries: SftpEntry[]
    }
  | {
      type: 'sftp.result'
      requestId: string
      ok: true
      op: 'read'
      path: string
      bytes: number
      content: string
      encoding: 'utf8' | 'base64'
    }
  | {
      type: 'sftp.result'
      requestId: string
      ok: true
      op: 'write'
      path: string
      bytes: number
    }
  | {
      type: 'sftp.result'
      requestId: string
      ok: true
      op: 'rename'
      from: string
      to: string
    }
  | {
      type: 'sftp.result'
      requestId: string
      ok: true
      op: 'posixRename'
      from: string
      to: string
    }
  | {
      type: 'sftp.result'
      requestId: string
      ok: true
      op: 'unlink' | 'mkdir' | 'rmdir'
      path: string
    }
  | {
      type: 'sftp.result'
      requestId: string
      ok: true
      op: 'stat'
      path: string
      stat: SftpStat
    }
  | {
      type: 'sftp.result'
      requestId: string
      ok: false
      error: string
      code?: number | string
    }
  | { type: 'error'; code?: string; message: string; level?: string }

// ───────── Local-storage data models (browser only) ─────────

export interface ServerProfile {
  id: string
  alias?: string
  host: string
  port: number
  username: string
  authMethod: 'password' | 'privateKey'
  /** Set true if the user opted to remember the secret on this device. */
  saveSecret: boolean
  /** Encrypted blob (WebCrypto AES-GCM); only populated when saveSecret is true. */
  encryptedSecret?: string
  defaultPath?: string
  knownHostFingerprint?: string
  tags?: string[]
  createdAt: string
  updatedAt: string
  lastConnectedAt?: string
}

export interface ConnectionHistoryEntry {
  id: string
  serverProfileId: string
  connectedAt: string
  disconnectedAt?: string
  status: 'success' | 'failed'
  errorCode?: string
}

export interface KnownHost {
  /** `host:port` — same hostId the worker reports. */
  id: string
  host: string
  port: number
  algorithm: string
  /** SHA-256 hex without separators — what we compare on subsequent connects. */
  sha256: string
  /** OpenSSH-style 'SHA256:…' for display. */
  openssh: string
  trustedAt: string
  lastSeenAt: string
}

export interface UserPreferences {
  theme: 'dark' | 'light' | 'system'
  terminalFontSize: number
  terminalFontFamily: string
  editorFontSize: number
  helperBarLayout: 'compact' | 'full'
  keepAliveIntervalSec: number
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  theme: 'dark',
  terminalFontSize: 14,
  terminalFontFamily:
    "ui-monospace, 'Cascadia Code', 'JetBrains Mono', Menlo, Consolas, monospace",
  editorFontSize: 14,
  helperBarLayout: 'compact',
  keepAliveIntervalSec: 30,
}
