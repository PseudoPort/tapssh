// Servers that do what OpenSSH doesn't, or not on demand. The fixture `listen`
// in test.ts starts them.

import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import ssh2 from 'ssh2'
import type { Attributes, Connection } from 'ssh2'

const { Server } = ssh2
const { OPEN_MODE, STATUS_CODE } = ssh2.utils.sftp

function sshServer(onConnection: (client: Connection) => void) {
  const hostKeys = [readFileSync('/etc/ssh/ssh_host_ed25519_key', 'utf8')]
  return new Server({ hostKeys }, (client) => onConnection(client.on('error', () => {})))
}

/** Accepts a connection and never says a word. */
export const silentServer = () => createServer((socket) => socket.on('error', () => {}))

/** Never answers a login. */
export const undecidedServer = () => sshServer((client) => client.on('authentication', () => {}))

/**
 * Asks these questions during the login, one round after the other, and lets
 * everybody in who answers. A round without questions is just a notice.
 */
export const askingServer = (...rounds: string[][]) =>
  sshServer((client) =>
    client.on('authentication', (attempt) => {
      if (attempt.method !== 'keyboard-interactive') return attempt.reject(['keyboard-interactive'])
      const ask = (round: number) => {
        const questions = rounds[round]
        if (!questions) return attempt.accept()
        attempt.prompt(
          questions.map((prompt) => ({ prompt, echo: false })),
          () => ask(round + 1),
        )
      }
      ask(0)
    }),
  )

/** Says hello and then hangs up, giving a reason. */
export const refusingServer = (reason: string) =>
  createServer((socket) => {
    socket.on('error', () => {})
    const text = Buffer.from(reason)
    const length = (value: number) => Buffer.from([0, 0, value >> 8, value & 255])
    const SSH_MSG_DISCONNECT = 1
    const TOO_MANY_CONNECTIONS = 12
    const NO_LANGUAGE = length(0)
    const message = Buffer.concat([
      Buffer.from([SSH_MSG_DISCONNECT]),
      length(TOO_MANY_CONNECTIONS),
      length(text.length),
      text,
      NO_LANGUAGE,
    ])
    // A packet is a multiple of 8 bytes long, with at least 4 bytes of padding.
    const padding = 11 - (message.length % 8)
    const packet = [
      length(1 + message.length + padding),
      Buffer.from([padding]),
      message,
      Buffer.alloc(padding),
    ]
    // Leave the browser some time to attach.
    setTimeout(() => socket.write(Buffer.concat([Buffer.from('SSH-2.0-Test\r\n'), ...packet])), 500)
  })

export interface FakeFile {
  contents: string
  mode: number
}

export interface FileServerOptions {
  files: Record<string, FakeFile>
  /** Permissions of new files, whatever the client asks for. */
  newFileMode?: number
  refusesChmod?: boolean
  hidesPermissions?: boolean
  /** How it takes a request to replace a file by another one in one step. */
  posixRename?: 'works' | 'fails' | 'unknown'
}

/** Accepts every login and gives access to files in memory. */
export const fileServer = ({
  files,
  newFileMode,
  refusesChmod = false,
  hidesPermissions = false,
  posixRename = 'unknown',
}: FileServerOptions) =>
  sshServer((client) => {
    client.on('authentication', (attempt) => attempt.accept())
    client.on('session', (accept) => accept().on('sftp', (acceptSftp) => serveFiles(acceptSftp())))

    function serveFiles(sftp: ssh2.SftpChannel) {
      const { OK, EOF, NO_SUCH_FILE, FAILURE, OP_UNSUPPORTED } = STATUS_CODE
      const opened: string[] = []
      const versions = new Map<string, number>()

      const attributes = (path: string): Attributes => ({
        ...(hidesPermissions ? {} : { mode: 0o100000 | files[path]!.mode }),
        uid: 1,
        gid: 1,
        size: files[path]!.contents.length,
        atime: 0,
        mtime: 1_700_000_000 + (versions.get(path) ?? 0),
      })
      const stat = (id: number, path: string) =>
        files[path] ? sftp.attrs(id, attributes(path)) : sftp.status(id, NO_SUCH_FILE)
      const move = (from: string, to: string) => {
        files[to] = files[from]!
        delete files[from]
      }

      sftp.on('STAT', stat)
      sftp.on('LSTAT', stat)
      sftp.on('SETSTAT', (id, path, { mode }) => {
        if (refusesChmod) return sftp.status(id, OP_UNSUPPORTED)
        if (mode !== undefined) files[path]!.mode = mode & 0o7777
        sftp.status(id, OK)
      })
      sftp.on('OPEN', (id, path, flags, { mode = 0o644 }) => {
        const exists = !!files[path]
        if (exists && flags & OPEN_MODE.EXCL) return sftp.status(id, FAILURE)
        if (!exists && !(flags & OPEN_MODE.CREAT)) return sftp.status(id, NO_SUCH_FILE)
        if (!exists) files[path] = { contents: '', mode: newFileMode ?? mode & 0o7777 }
        if (flags & OPEN_MODE.TRUNC) files[path]!.contents = ''
        sftp.handle(id, Buffer.from([opened.push(path) - 1]))
      })
      sftp.on('READ', (id, handle, offset, length) => {
        const piece = Buffer.from(files[opened[handle[0]!]!]!.contents).subarray(
          offset,
          offset + length,
        )
        if (piece.length) sftp.data(id, piece)
        else sftp.status(id, EOF)
      })
      sftp.on('WRITE', (id, handle, offset, data) => {
        const path = opened[handle[0]!]!
        files[path]!.contents = files[path]!.contents.slice(0, offset) + data
        versions.set(path, (versions.get(path) ?? 0) + 1)
        sftp.status(id, OK)
      })
      sftp.on('CLOSE', (id) => sftp.status(id, OK))
      sftp.on('REMOVE', (id, path) => {
        delete files[path]
        sftp.status(id, OK)
      })
      sftp.on('RENAME', (id, from, to) => {
        if (files[to]) return sftp.status(id, FAILURE)
        move(from, to)
        sftp.status(id, OK)
      })
      sftp.on('EXTENDED', (id, name, data) => {
        if (name !== 'posix-rename@openssh.com' || posixRename === 'unknown')
          return sftp.status(id, OP_UNSUPPORTED)
        if (posixRename === 'fails') return sftp.status(id, FAILURE)
        const fromLength = data.readUInt32BE(0)
        move(data.toString('utf8', 4, 4 + fromLength), data.toString('utf8', 8 + fromLength))
        sftp.status(id, OK)
      })
    }
  })
