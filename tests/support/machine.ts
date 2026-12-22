// The tests run on the machine that plays the server, as root. So they can look
// at the files and processes behind what the app shows.

import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  chownSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

/** A name for this machine, because the worker refuses to connect to localhost. */
export const HOST = 'testbox'
export const USERNAME = 'tester'
export const PASSWORD = 'Passw0rd-test'

const HOME = '/home/tester'

/** Runs a shell script as root and returns what it prints. */
export function sh(script: string): string {
  return execFileSync('bash', ['-ec', script], { encoding: 'utf8' }).trim()
}

export function isMountPoint(path: string): boolean {
  return sh(`mountpoint -q ${path} && echo yes || echo no`) === 'yes'
}

/** Whether there is a process whose command line starts with this. */
export function isRunning(command: string): boolean {
  return sh(`pgrep -f '^${command}' || true`) !== ''
}

/** A folder for one test, in the home of the user that the tests log in as. */
export class Folder {
  readonly path = mkdtempSync(`${HOME}/test-`)
  private readonly owner = statSync(HOME)

  constructor() {
    chownSync(this.path, this.owner.uid, this.owner.gid)
    chmodSync(this.path, 0o755)
  }

  /** Runs a shell script in the folder, as its owner. */
  sh(script: string): string {
    const command = ['-u', USERNAME, '--', 'bash', '-ec', script]
    return execFileSync('runuser', command, { cwd: this.path, encoding: 'utf8' }).trim()
  }

  at(name: string): string {
    return join(this.path, name)
  }

  /** Puts a file in the folder, for its owner. */
  write(name: string, contents: string | Buffer): void {
    writeFileSync(this.at(name), contents)
    chownSync(this.at(name), this.owner.uid, this.owner.gid)
  }

  bytes(name: string): Buffer {
    return readFileSync(this.at(name))
  }

  /** The text of a file, or null if there is no such file. */
  read(name: string): string | null {
    return existsSync(this.at(name)) ? this.bytes(name).toString() : null
  }

  /** Everything in the folder, including what the worker may have left behind. */
  names(): string[] {
    return readdirSync(this.path).sort()
  }

  /** Who may do what with a file, such as `tester:webteam 664`. */
  access(name: string): string {
    return execFileSync('stat', ['-c', '%U:%G %a', this.at(name)], { encoding: 'utf8' }).trim()
  }

  /** Changes when another file takes the place of this one. */
  inode(name: string): number {
    return statSync(this.at(name)).ino
  }

  remove(): void {
    rmSync(this.path, { recursive: true, force: true, maxRetries: 3 })
  }
}
