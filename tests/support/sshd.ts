// A real OpenSSH server that belongs to one test.

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface SshdOptions {
  /** More lines for sshd_config. They win over the ones below. */
  config?: string[]
  hostKeys?: ('ed25519' | 'ecdsa' | 'rsa')[]
  /** Any free one, unless it has to be the same as before. */
  port?: number
  /** The command that gives access to files. */
  sftp?: string
}

const SFTP_SERVER = '/usr/lib/openssh/sftp-server'

export class Sshd {
  /** What sshd wrote to its log. */
  log = ''
  private keys = 0

  private constructor(
    readonly port: number,
    private readonly process: ChildProcess,
    private readonly folder: string,
  ) {}

  static async start(options: SshdOptions = {}): Promise<Sshd> {
    const {
      config = [],
      hostKeys = ['ed25519', 'ecdsa', 'rsa'],
      port = await freePort(),
      sftp = SFTP_SERVER,
    } = options
    const folder = mkdtempSync(join(tmpdir(), 'tapssh-sshd-'))
    chmodSync(folder, 0o755)
    writeFileSync(join(folder, 'authorized_keys'), '')
    writeFileSync(
      join(folder, 'sshd_config'),
      [
        ...config,
        `Port ${port}`,
        'ListenAddress 127.0.0.1',
        ...hostKeys.map((type) => `HostKey /etc/ssh/ssh_host_${type}_key`),
        `AuthorizedKeysFile ${folder}/authorized_keys`,
        `Subsystem sftp ${sftp}`,
        'PasswordAuthentication yes',
        'KbdInteractiveAuthentication no',
        'PermitRootLogin yes',
        'PidFile none',
        'PrintMotd no',
        'StrictModes no',
        'UsePAM yes',
        '',
      ].join('\n'),
    )
    mkdirSync('/run/sshd', { recursive: true })

    const child = spawn('/usr/sbin/sshd', ['-D', '-e', '-f', join(folder, 'sshd_config')], {
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const server = new Sshd(port, child, folder)
    await new Promise<void>((resolve, reject) => {
      child.on('exit', () => reject(new Error(`sshd did not start:\n${server.log}`)))
      child.stderr.on('data', (data) => {
        server.log += data
        if (server.log.includes('Server listening')) resolve()
      })
    })
    return server
  }

  /** Makes a key that this server accepts from every user, and returns its private half. */
  newKey(type: string, passphrase = ''): string {
    const file = join(this.folder, `key-${++this.keys}`)
    execFileSync('ssh-keygen', ['-q', '-t', ...type.split(' '), '-N', passphrase, '-f', file])
    appendFileSync(join(this.folder, 'authorized_keys'), readFileSync(`${file}.pub`))
    return readFileSync(file, 'utf8')
  }

  /** How many connections are open. */
  connections(): number {
    return processes().filter((p) => p.parent === this.process.pid).length
  }

  /** The ids of programs with this name that run for someone who is logged in here. */
  programs(name: string): number[] {
    return descendants(this.process.pid!)
      .filter((p) => p.name === name)
      .map((p) => p.pid)
  }

  stop(): void {
    for (const pid of [...descendants(this.process.pid!).map((p) => p.pid), this.process.pid!]) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // It has just ended by itself.
      }
    }
    rmSync(this.folder, { recursive: true, force: true })
  }
}

/** A port that nothing listens on. */
export async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

interface Process {
  pid: number
  parent: number
  name: string
}

function processes(): Process[] {
  const table = execFileSync('ps', ['-eo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
  return table
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .map(([pid, parent, name]) => ({ pid: Number(pid), parent: Number(parent), name: name! }))
}

function descendants(pid: number): Process[] {
  const all = processes()
  const found = all.filter((p) => p.parent === pid)
  for (const one of found) found.push(...all.filter((p) => p.parent === one.pid))
  return found
}
