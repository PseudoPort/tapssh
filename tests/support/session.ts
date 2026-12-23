// Talks to the worker like the web app does, but without a browser.

import { randomUUID } from 'node:crypto'
import { FILE_CHUNK_BYTES } from '@tapssh/shared'
import type {
  ClientMessage,
  CreateSessionError,
  CreateSessionRequest,
  CreateSessionResponse,
  FileStat,
  FileVersion,
  ServerMessage,
  SessionState,
  SessionStatus,
  SftpErrorCode,
  SftpReply,
  SftpRequest,
} from '@tapssh/shared'
import { HOST, PASSWORD, USERNAME } from './machine'
import { WORKER } from './workers'

/** Longer than the worker's own limit for any step of a login. */
const LOGIN_TIMEOUT = 35_000

type Message<Type extends ServerMessage['type']> = Extract<ServerMessage, { type: Type }>
type WithoutId<T> = T extends unknown ? Omit<T, 'requestId'> : never
type Reply<Op extends SftpReply['op']> = Extract<SftpReply, { op: Op }>

/** The worker allows an address 30 new sessions a minute, so each request gets another one. */
export const anyAddress = () => ({ 'cf-connecting-ip': `test-${randomUUID()}` })

/** Logs in as the test user with the password, unless told otherwise. */
export type LoginTo = { port: number } & Partial<CreateSessionRequest>

export async function createSession(login: LoginTo, worker = WORKER) {
  const { host, port, username, password, privateKey, passphrase } = login
  const send = () =>
    fetch(`${worker}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...anyAddress() },
      body: JSON.stringify({
        host: host ?? HOST,
        port,
        username: username ?? USERNAME,
        password: password ?? (privateKey === undefined ? PASSWORD : undefined),
        privateKey,
        passphrase,
      }),
    })
  let response = await send()
  // Not from our worker: now and then `wrangler dev` loses a request, and asks to send it again.
  if (response.status === 503) response = await send()
  const body = (await response.json()) as CreateSessionResponse | CreateSessionError
  return { httpStatus: response.status, ...body }
}

export async function sessionState(
  id: string,
  worker = WORKER,
): Promise<SessionState & { httpStatus: number }> {
  const response = await fetch(`${worker}/api/sessions/${id}/state`)
  return { httpStatus: response.status, ...((await response.json()) as SessionState) }
}

/** What the Disconnect button does. */
export function endSession(id: string, worker = WORKER): Promise<Response> {
  return fetch(`${worker}/api/sessions/${id}/disconnect`, { method: 'POST' })
}

/** Starts a session, trusts the server and waits until the login is done. */
export async function connect(login: LoginTo, query = '', worker = WORKER): Promise<Session> {
  const session = await attach(await newSessionId(login, worker), query, worker)
  await session.trustHost()
  await session.ready()
  return session
}

export async function newSessionId(login: LoginTo, worker = WORKER): Promise<string> {
  const created = await createSession(login, worker)
  if (!created.ok) throw new Error(`The worker refused to connect: ${created.error}`)
  return created.sessionId
}

/** Opens a WebSocket to a session that exists already. */
export async function attach(id: string, query = '', worker = WORKER): Promise<Session> {
  const socket = new WebSocket(`${worker.replace('http', 'ws')}/ws/session/${id}${query}`)
  const session = new Session(id, socket)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error('The worker refused the WebSocket'))
  })
  return session
}

export class RequestFailed extends Error {
  constructor(
    readonly code: SftpErrorCode,
    message: string,
  ) {
    super(message)
  }
}

export class Session {
  /** Everything the worker sent, except for the terminal output. */
  readonly messages: ServerMessage[] = []
  /** The terminal output, and where in the stream it ends. */
  output = ''
  position = 0
  /** The last bit of `output`. Cutting it off there each time takes long after megabytes. */
  private outputEnd = ''
  closed: { code: number; reason: string } | null = null

  private readonly requests = new Map<
    string,
    { resolve: (reply: SftpReply) => void; reject: (error: Error) => void }
  >()
  private readonly waiting = new Set<() => void>()

  constructor(
    readonly id: string,
    private readonly socket: WebSocket,
  ) {
    socket.onmessage = ({ data }) => this.receive(JSON.parse(data))
    socket.onclose = ({ code, reason }) => {
      this.closed = { code, reason }
      for (const { reject } of this.requests.values())
        reject(new Error(`The connection closed: ${reason}`))
      this.requests.clear()
      this.wakeUp()
    }
  }

  send(message: ClientMessage): void {
    this.sendRaw(JSON.stringify(message))
  }

  sendRaw(text: string): void {
    this.socket.send(text)
  }

  /** Waits until the worker has dealt with everything that was sent before this. */
  async handled(): Promise<void> {
    const pongs = this.all('pong').length
    this.send({ type: 'ping' })
    await this.waitFor('an answer to a ping', () => this.all('pong').length > pongs)
  }

  /** Closes the WebSocket. The session goes on without it. */
  detach(): void {
    this.socket.close()
  }

  /** Waits until `check` returns something, and looks again after every message. */
  waitFor<T>(
    what: string,
    check: () => T | null | undefined | false,
    timeout = 10_000,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const look = () => {
        const found = check()
        if (found === null || found === undefined || found === false) return
        done()
        resolve(found)
      }
      const timer = setTimeout(() => {
        done()
        const last = JSON.stringify({
          closed: this.closed,
          messages: this.messages.slice(-5),
          output: this.output.slice(-300),
        })
        reject(new Error(`Waited ${timeout / 1000} s for ${what}. The session so far: ${last}`))
      }, timeout)
      const done = () => {
        clearTimeout(timer)
        this.waiting.delete(look)
      }
      this.waiting.add(look)
      look()
    })
  }

  all<Type extends ServerMessage['type']>(type: Type): Message<Type>[] {
    return this.messages.filter((message): message is Message<Type> => message.type === type)
  }

  /** Waits for the first message of a type. */
  first<Type extends ServerMessage['type']>(type: Type, timeout?: number): Promise<Message<Type>> {
    return this.waitFor(`a message "${type}"`, () => this.all(type)[0], timeout)
  }

  async trustHost(): Promise<void> {
    // A login that fails early never gets to the question.
    await this.waitFor(
      'the host key',
      () => this.closed ?? this.all('host.fingerprint')[0],
      LOGIN_TIMEOUT,
    )
    if (!this.closed) this.send({ type: 'host.trust' })
  }

  /** Waits until the login is done, and fails with the reason if it is refused. */
  async ready(): Promise<void> {
    await this.waitFor('the login', () => this.closed ?? this.status('ready'), LOGIN_TIMEOUT)
    if (this.closed)
      throw new Error(`The login failed: ${this.status('closed')?.reason ?? this.closed.reason}`)
  }

  status(status: SessionStatus): Message<'status'> | undefined {
    return this.all('status').find((message) => message.status === status)
  }

  end(timeout?: number): Promise<{ code: number; reason: string }> {
    return this.waitFor('the end of the session', () => this.closed, timeout)
  }

  // ───────── Terminal ─────────

  async openShell(rows = 24, cols = 80): Promise<void> {
    this.send({ type: 'shell.start', rows, cols })
    await this.waitFor('a prompt', () => this.promptNumber())
  }

  type(text: string, options: { auto?: boolean } = {}): void {
    this.send({ type: 'terminal.input', data: Buffer.from(text).toString('base64'), ...options })
  }

  /** Types a command, waits until it is done and returns what it printed. */
  async run(command: string, timeout?: number): Promise<string> {
    const number = this.promptNumber()
    if (number === null) throw new Error(`There is no prompt: ${this.output.slice(-300)}`)
    const start = this.output.length
    this.type(`${command}\n`)
    await this.waitFor(`"${command}" to finish`, () => this.promptNumber() === number + 1, timeout)
    const lines = plainText(this.output.slice(start)).split('\r\n')
    return lines.slice(1, -1).join('\n')
  }

  /** Waits for a line with exactly this text. */
  printed(line: string): Promise<unknown> {
    return this.waitFor(`the line "${line}"`, () =>
      plainText(this.output).split('\r\n').includes(line),
    )
  }

  /** The number in the prompt, or null while a program runs. */
  promptNumber(): number | null {
    const prompt = /(?:^|\n)(\d+)\$ $/.exec(plainText(this.outputEnd))
    return prompt && Number(prompt[1])
  }

  // ───────── Files ─────────

  request<Op extends SftpReply['op']>(request: WithoutId<SftpRequest>): Promise<Reply<Op>> {
    const requestId = randomUUID()
    return new Promise<SftpReply>((resolve, reject) => {
      if (this.closed) return reject(new Error(`The connection is closed: ${this.closed.reason}`))
      this.requests.set(requestId, { resolve, reject })
      this.send({ ...request, requestId } as SftpRequest)
    }) as Promise<Reply<Op>>
  }

  async list(path: string): Promise<string[]> {
    return (await this.request<'list'>({ type: 'sftp.list', path })).entries.map(
      (entry) => entry.name,
    )
  }

  async stat(path: string): Promise<FileStat> {
    return (await this.request<'stat'>({ type: 'sftp.stat', path })).stat
  }

  async read(path: string): Promise<{ stat: FileStat; data: Buffer }> {
    const handle = randomUUID()
    const { stat } = await this.request<'open'>({ type: 'sftp.open', handle, path })
    const pieces: Buffer[] = []
    for (let offset = 0, eof = false; !eof;) {
      const piece = await this.request<'read'>({
        type: 'sftp.read',
        handle,
        offset,
        length: FILE_CHUNK_BYTES,
      })
      pieces.push(Buffer.from(piece.data, 'base64'))
      offset += pieces.at(-1)!.length
      eof = piece.eof
    }
    await this.request({ type: 'sftp.close', handle })
    return { stat, data: Buffer.concat(pieces) }
  }

  /** Saves a file in one go, and returns what the worker says about the result. */
  async write(path: string, contents: string | Buffer, how: SaveOptions = {}): Promise<FileStat> {
    const save = this.startSave(path, how)
    try {
      await save.write(contents)
      return await save.commit()
    } finally {
      await save.close()
    }
  }

  /** Saves a file step by step. */
  startSave(path: string, { ifExists = 'replace', expect }: SaveOptions = {}) {
    const handle = randomUUID()
    const created = this.request({ type: 'sftp.create', handle, path, ifExists, expect })
    // `write` reports it.
    created.catch(() => {})
    return {
      write: async (contents: string | Buffer) => {
        const data = Buffer.from(contents)
        const pieces: Promise<unknown>[] = [created]
        for (let at = 0; at < data.length; at += FILE_CHUNK_BYTES) {
          const piece = data.subarray(at, at + FILE_CHUNK_BYTES).toString('base64')
          pieces.push(this.request({ type: 'sftp.write', handle, data: piece }))
        }
        await Promise.all(pieces)
      },
      commit: async () => (await this.request<'commit'>({ type: 'sftp.commit', handle })).stat,
      // Nothing is left to close if the connection is gone.
      close: () =>
        this.request({ type: 'sftp.close', handle }).then(
          () => {},
          () => {},
        ),
    }
  }

  private receive(message: ServerMessage): void {
    if (message.type === 'terminal.output') {
      const text = Buffer.from(message.data, 'base64').toString('latin1')
      this.output += text
      this.outputEnd = (this.outputEnd + text).slice(-200)
      this.position = message.end
    } else {
      this.messages.push(message)
    }
    if (message.type === 'sftp.result') {
      const request = this.requests.get(message.requestId)
      this.requests.delete(message.requestId)
      if (message.ok) request?.resolve(message)
      else request?.reject(new RequestFailed(message.code, message.error))
    }
    this.wakeUp()
  }

  private wakeUp(): void {
    for (const look of [...this.waiting]) look()
  }
}

interface SaveOptions {
  ifExists?: 'replace' | 'fail'
  expect?: FileVersion
}

/** Without the codes that turn paste protection on and off around each command. */
function plainText(output: string): string {
  return output.replace(/\x1b\[\?2004[hl]\r?/g, '')
}
