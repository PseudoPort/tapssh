/**
 * TapSSH WebSocket message protocol.
 *
 * Browser ⇄ Cloudflare Worker (Durable Object SSHSession).
 * All payloads are JSON. Binary data (terminal bytes, file contents) is base64.
 *
 * This file is the contract. Worker and web import from `@tapssh/shared`.
 */

// ───────── Limits both sides agree on ─────────

/**
 * How long an SSH session survives with no browser attached. A Durable Object
 * is billed for the whole time, so this is a cost setting as much as a comfort
 * one. The READMEs mention the same number.
 */
export const SESSION_GRACE_MS = 2 * 60 * 60_000 // 2 hours

/** File contents travel in pieces of this size. */
export const FILE_CHUNK_BYTES = 64 * 1024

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

/** `GET /api/sessions/:id/state`. Answers 410 with status 'closed' once a session is gone. */
export interface SessionState {
  status: SessionStatus
  closedReason: string | null
}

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
  | {
      type: 'terminal.input'
      data: string /* base64 */
      /**
       * Set for what a terminal answers by itself when a program asks it
       * something. Only one of the attached terminals gets to answer.
       */
      auto?: boolean
    }
  | { type: 'terminal.resize'; rows: number; cols: number }
  /**
   * Bytes of terminal output drawn since the last ack. The worker pauses the
   * shell while a client is too far behind. A client that never acks is not
   * throttled, so send one with 0 bytes on attach to opt in.
   */
  | { type: 'terminal.ack'; bytes: number }
  | SftpRequest
  | { type: 'ping' }
  | { type: 'host.trust' }
  | { type: 'host.reject' }
  | { type: 'disconnect' }

/**
 * File contents move through a `handle`, an id the client makes up. Requests on
 * one handle run in the order they were sent, so a client may send several
 * without waiting for the answers.
 *
 * Read:  open → read … → close
 * Write: create → write … → commit. The target only changes on commit, and
 *        closing the handle before that throws the new contents away.
 */
export type SftpRequest =
  /** A relative path starts in the home folder. The answer has the absolute one. */
  | { type: 'sftp.list'; requestId: string; path: string }
  | { type: 'sftp.stat'; requestId: string; path: string }
  | { type: 'sftp.rename'; requestId: string; from: string; to: string }
  | { type: 'sftp.unlink'; requestId: string; path: string }
  | { type: 'sftp.mkdir'; requestId: string; path: string }
  | { type: 'sftp.rmdir'; requestId: string; path: string }
  | { type: 'sftp.open'; requestId: string; handle: string; path: string }
  | { type: 'sftp.read'; requestId: string; handle: string; offset: number; length: number }
  | {
      type: 'sftp.create'
      requestId: string
      handle: string
      path: string
      /** 'fail' answers with code 'exists' instead of touching an existing file. */
      ifExists: 'replace' | 'fail'
      /** Refuse with code 'changed' unless the file still looks like this. */
      expect?: FileVersion
    }
  | { type: 'sftp.write'; requestId: string; handle: string; data: string /* base64 */ }
  | { type: 'sftp.commit'; requestId: string; handle: string }
  | { type: 'sftp.close'; requestId: string; handle: string }

// ───────── Server → client messages ─────────

export interface SftpEntry {
  name: string
  longname: string
  size?: number
  mode?: number
  mtime?: number
}

/** Enough to notice that a file changed since we last looked at it. */
export interface FileVersion {
  size: number
  /** Seconds since the epoch. */
  mtime: number
}

export interface FileStat extends FileVersion {
  /** 'other' covers pipes, sockets and devices, which must never be opened. */
  kind: 'file' | 'directory' | 'other'
  mode: number
}

export type SftpReply =
  | { op: 'list'; path: string; entries: SftpEntry[] }
  | { op: 'stat'; stat: FileStat }
  | { op: 'open'; stat: FileStat }
  | { op: 'read'; offset: number; data: string /* base64 */; eof: boolean }
  | { op: 'commit'; stat: FileStat }
  | { op: 'done' }

export type SftpErrorCode =
  | 'not-found'
  | 'denied'
  | 'exists'
  | 'changed'
  | 'not-a-file'
  | 'unsupported'
  | 'failed'

export type SftpResult =
  | ({ type: 'sftp.result'; requestId: string; ok: true } & SftpReply)
  | { type: 'sftp.result'; requestId: string; ok: false; error: string; code: SftpErrorCode }

export type ServerMessage =
  | { type: 'status'; status: SessionStatus; reason?: string }
  | { type: 'host.fingerprint'; fingerprint: HostKeyFingerprint; expiresInMs: number }
  | { type: 'terminal.opened' }
  /**
   * Sent on attach when there is earlier output to catch up on, followed by
   * that output and then `terminal.live`. With `reset` the output starts over,
   * so clear the terminal first. Without it, it continues where `?since=` left
   * off.
   */
  | { type: 'resumed'; reset: boolean }
  | {
      type: 'terminal.output'
      data: string /* base64 */
      /** Position in the output stream after this piece, for `?since=`. */
      end: number
    }
  | { type: 'terminal.live' }
  | { type: 'terminal.close'; code: number | null; signal?: string }
  | { type: 'pong' }
  | SftpResult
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
  /** Or `user@host:port` for a server that never accepted a login. */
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
