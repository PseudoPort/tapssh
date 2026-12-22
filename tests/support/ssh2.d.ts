// ssh2 ships no types. These cover what fake-servers.ts uses.

declare module 'ssh2' {
  export class Server {
    constructor(options: { hostKeys: string[] }, onConnection: (client: Connection) => void)
    listen(port: number, host: string, ready: () => void): void
    address(): { port: number }
    close(): void
  }

  export interface Connection {
    on(event: 'error', listener: (error: Error) => void): this
    on(event: 'authentication', listener: (attempt: LoginAttempt) => void): this
    on(event: 'ready', listener: () => void): this
    on(event: 'session', listener: (accept: () => Session) => void): this
  }

  export interface LoginAttempt {
    method: string
    accept(): void
    reject(methodsLeft?: string[]): void
    /** Asks questions. Only for the method `keyboard-interactive`. */
    prompt(
      questions: { prompt: string; echo: boolean }[],
      onAnswers: (answers: string[]) => void,
    ): void
  }

  export interface Session {
    on(event: 'sftp', listener: (accept: () => SftpChannel) => void): this
  }

  export interface Attributes {
    mode?: number
    uid: number
    gid: number
    size: number
    atime: number
    mtime: number
  }

  /** The first argument of each listener is the id of the request, for the answer. */
  export interface SftpChannel {
    on(event: 'STAT' | 'LSTAT' | 'REMOVE', listener: (id: number, path: string) => void): this
    on(
      event: 'SETSTAT',
      listener: (id: number, path: string, to: Partial<Attributes>) => void,
    ): this
    on(
      event: 'OPEN',
      listener: (id: number, path: string, flags: number, as: Partial<Attributes>) => void,
    ): this
    on(
      event: 'READ',
      listener: (id: number, handle: Buffer, offset: number, length: number) => void,
    ): this
    on(
      event: 'WRITE',
      listener: (id: number, handle: Buffer, offset: number, data: Buffer) => void,
    ): this
    on(event: 'CLOSE', listener: (id: number, handle: Buffer) => void): this
    on(event: 'RENAME', listener: (id: number, from: string, to: string) => void): this
    on(event: 'EXTENDED', listener: (id: number, name: string, data: Buffer) => void): this
    status(id: number, code: number): void
    handle(id: number, handle: Buffer): void
    data(id: number, data: Buffer): void
    attrs(id: number, attributes: Attributes): void
  }

  export const utils: {
    sftp: {
      OPEN_MODE: Record<'WRITE' | 'CREAT' | 'TRUNC' | 'EXCL', number>
      STATUS_CODE: Record<'OK' | 'EOF' | 'NO_SUCH_FILE' | 'FAILURE' | 'OP_UNSUPPORTED', number>
    }
  }
}
