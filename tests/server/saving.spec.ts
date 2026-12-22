import { randomBytes } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { type FakeFile, type FileServerOptions, fileServer } from '../support/fake-servers'
import { isMountPoint, sh } from '../support/machine'
import { attach, connect, endSession, sessionState } from '../support/session'
import { expect, test } from '../support/test'

test.describe('saving a file', () => {
  for (const [what, prepare] of [
    ['a private file', 'chmod 600 file'],
    ['a script', 'chmod 755 file'],
    ["a group's file", 'chgrp webteam file; chmod 664 file'],
    ['a write-protected file', 'chmod 444 file'],
    ['a setuid program', 'chmod 4755 file'],
    ['a setgid program', 'chmod 2755 file'],
    ['a file with the sticky bit', 'chmod 1644 file'],
    ['a file that nobody may read', 'chmod 000 file'],
    ['a file that can only be written', 'chmod 200 file'],
  ] as const) {
    test(`keeps the owner and the permissions of ${what}`, async ({ server, folder }) => {
      folder.sh(`echo old > file; ${prepare}`)
      const before = folder.access('file')
      const inode = folder.inode('file')

      const session = await connect(server)
      await session.write(folder.at('file'), 'new\n')

      expect(folder.read('file')).toBe('new\n')
      expect(folder.access('file')).toBe(before)
      expect(folder.inode('file'), 'swapped in one step').not.toBe(inode)
      expect(folder.names()).toEqual(['file'])
    })
  }

  test("as root leaves a user's file to that user", async ({ server, folder }) => {
    folder.sh('echo old > private; chmod 600 private; echo old > setuid; chmod 4755 setuid')
    const root = await connect({
      port: server.port,
      username: 'root',
      privateKey: server.newKey('ed25519'),
    })
    await root.write(folder.at('private'), 'new\n')
    await root.write(folder.at('setuid'), 'new\n')
    expect(folder.access('private')).toBe('tester:tester 600')
    expect(folder.access('setuid')).toBe('tester:tester 4755')
  })

  test('that belongs to someone else writes into it, so that it stays theirs', async ({
    server,
    folder,
  }) => {
    sh(`cd ${folder.path}; echo old > file; chown root:webteam file; chmod 664 file`)
    const inode = folder.inode('file')
    const session = await connect(server)
    await session.write(folder.at('file'), 'new\n')
    expect(folder.read('file')).toBe('new\n')
    expect(folder.access('file')).toBe('root:webteam 664')
    expect(folder.inode('file')).toBe(inode)
  })

  test('works in a folder where the user cannot create files', async ({ server, folder }) => {
    folder.sh('echo old > file; chmod 640 file')
    sh(`chown root:root ${folder.path}`)
    const session = await connect(server)
    await session.write(folder.at('file'), 'new\n')
    expect(folder.read('file')).toBe('new\n')
    expect(folder.access('file')).toBe('tester:tester 640')
  })

  test('through a link changes the file behind it and keeps the link', async ({
    server,
    folder,
  }) => {
    folder.sh('mkdir real; echo old > real/target; ln -s real/target link')
    const session = await connect(server)
    await session.write(folder.at('link'), 'new\n')
    expect(folder.read('real/target')).toBe('new\n')
    expect(folder.sh('readlink link')).toBe('real/target')
  })

  test('that is a mount point works, as with single files in Docker', async ({ server }) => {
    const file = '/etc/hostname'
    test.skip(!isMountPoint(file), `${file} is not a mount point here`)
    const original = readFileSync(file, 'utf8')
    const root = await connect({
      port: server.port,
      username: 'root',
      privateKey: server.newKey('ed25519'),
    })
    try {
      await root.write(file, 'new\n')
      expect(readFileSync(file, 'utf8')).toBe('new\n')
      expect(sh('ls -A /etc | grep tapssh || true')).toBe('')
    } finally {
      writeFileSync(file, original)
    }
  })

  test('that is new gives it ordinary permissions', async ({ server, folder }) => {
    const session = await connect(server)
    const stat = await session.write(folder.at('file'), 'brand new\n')
    expect(folder.access('file')).toMatch(/^tester:tester 6[46]4$/)
    expect(stat).toMatchObject({
      size: 10,
      mtime: Math.floor(statSync(folder.at('file')).mtimeMs / 1000),
    })
  })

  test('works for empty files and for large ones', async ({ server, folder }) => {
    const large = randomBytes(3_000_001)
    const session = await connect(server)
    await session.write(folder.at('empty'), '')
    await session.write(folder.at('large'), large)
    expect(folder.read('empty')).toBe('')
    expect(folder.bytes('large').equals(large)).toBe(true)
  })
})

test.describe('a file that changed on the server', () => {
  test('is not overwritten', async ({ server, folder }) => {
    const file = folder.at('file')
    const session = await connect(server)
    const first = await session.write(file, 'first\n')
    const second = await session.write(file, 'second version\n', { expect: first })

    await expect(session.write(file, 'stale\n', { expect: first })).rejects.toMatchObject({
      code: 'changed',
    })
    expect(folder.read('file')).toBe('second version\n')

    folder.sh('rm file')
    await expect(session.write(file, 'stale\n', { expect: second })).rejects.toMatchObject({
      code: 'changed',
    })
    expect(folder.names()).toEqual([])
  })

  test('is not overwritten either if that happened during the save', async ({ server, folder }) => {
    const session = await connect(server)
    const version = await session.write(folder.at('file'), 'one\n')
    const save = session.startSave(folder.at('file'), { expect: version })
    await save.write('mine\n')
    folder.sh('echo two >> file')
    await expect(save.commit()).rejects.toMatchObject({ code: 'changed' })
    await save.close()
    expect(folder.read('file')).toBe('one\ntwo\n')
    expect(folder.names()).toEqual(['file'])
  })
})

test.describe('an upload', () => {
  test('never replaces something by itself', async ({ server, folder }) => {
    folder.sh('echo old > file; mkdir folder')
    const session = await connect(server)
    const upload = (name: string) => session.write(folder.at(name), 'new', { ifExists: 'fail' })
    await expect(upload('file')).rejects.toMatchObject({ code: 'exists' })
    await expect(upload('folder')).rejects.toMatchObject({ code: 'not-a-file' })
    expect(folder.read('file')).toBe('old\n')
    expect(folder.names()).toEqual(['file', 'folder'])
  })

  test('wins alone when several want the same new name', async ({ server, folder }) => {
    const session = await connect(server)
    const uploads = ['one', 'two', 'three'].map((text) =>
      session.write(folder.at('file'), text, { ifExists: 'fail' }),
    )
    const results = await Promise.allSettled(uploads)
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(folder.names()).toEqual(['file'])
  })

  test('that is cut off leaves nothing behind', async ({ server, folder }) => {
    const session = await connect(server)
    const other = await attach(session.id, '?view=files')
    await session.startSave(folder.at('file')).write(randomBytes(1_000_000))
    expect(folder.names()).toEqual([expect.stringContaining('.tapssh')])

    session.detach()
    await expect.poll(() => folder.names()).toEqual([])
    expect((await other.stat(folder.path)).kind, 'the session goes on').toBe('directory')
  })

  test('that is under way when the session ends leaves nothing behind', async ({
    server,
    folder,
  }) => {
    const session = await connect(server)
    await session.startSave(folder.at('file')).write(randomBytes(1_000_000))
    expect(folder.names()).toHaveLength(1)
    await endSession(session.id)
    await expect.poll(() => folder.names()).toEqual([])
    await expect.poll(() => server.connections()).toBe(0)
  })
})

test('renaming a file onto another one is refused', async ({ server, folder }) => {
  folder.sh('echo one > one; echo two > two')
  const session = await connect(server)
  const rename = session.request({
    type: 'sftp.rename',
    from: folder.at('one'),
    to: folder.at('two'),
  })
  await expect(rename).rejects.toMatchObject({ code: 'exists' })
  expect(folder.read('two')).toBe('two\n')
})

test('a full disk leaves the old contents', async ({ server }) => {
  test.skip(!isMountPoint('/full-disk'), 'There is no small disk at /full-disk')
  sh('rm -rf /full-disk/*')
  const session = await connect(server)
  await session.write('/full-disk/file', 'original\n')
  await expect(session.write('/full-disk/file', Buffer.alloc(200_000, 'x'))).rejects.toMatchObject({
    code: 'failed',
  })
  expect(readFileSync('/full-disk/file', 'utf8')).toBe('original\n')
  expect(sh('ls -A /full-disk')).toBe('file')
})

for (const how of ['disconnecting', 'leaving the shell'] as const) {
  test(`${how} while a file is being overwritten finishes that first`, async ({
    server,
    folder,
  }) => {
    const size = 8_000_000
    // Someone else's file, which can't be swapped in one step.
    sh(
      `cd ${folder.path}; head -c ${size} /dev/zero > file; chown root:webteam file; chmod 664 file`,
    )
    const session = await connect(server)
    await session.openShell()
    const files = await attach(session.id, '?view=files')

    const before = statSync(folder.at('file')).mtimeMs
    const saved = files.write(folder.at('file'), Buffer.alloc(size, 'x')).catch(() => {})
    await expect
      .poll(() => statSync(folder.at('file')).mtimeMs, { intervals: [5], timeout: 20_000 })
      .not.toBe(before)

    if (how === 'disconnecting') {
      const start = Date.now()
      await endSession(session.id)
      expect(Date.now() - start, 'it answers without waiting for the save').toBeLessThan(2000)
    } else {
      session.type('exit\n')
    }
    await saved
    await expect.poll(() => server.connections()).toBe(0)
    expect(folder.bytes('file').equals(Buffer.alloc(size, 'x'))).toBe(true)
    expect(await sessionState(session.id)).toMatchObject({ httpStatus: 410 })
  })
}

test('a page from before an update is told to reload', async ({ server, folder }) => {
  folder.write('file', 'original')
  const path = folder.at('file')
  const session = await connect(server)
  // Version 1.0.0 named the file in every message, instead of opening it first.
  for (const message of [
    { type: 'sftp.read', path, encoding: 'utf8' },
    { type: 'sftp.write', path, content: 'new', encoding: 'utf8' },
    { type: 'sftp.posixRename', from: path, to: folder.at('other') },
  ]) {
    const request = session.request(message as never)
    await expect(request, message.type).rejects.toThrow('TapSSH was updated. Reload this page')
  }
  expect(folder.names()).toEqual(['file'])
  expect(folder.read('file')).toBe('original')
})

test.describe('saving works on a server that', () => {
  test('is an OpenSSH without posix-rename', async ({ startServer, folder }) => {
    folder.sh('echo old > file; chmod 600 file')
    const server = await startServer({ sftp: '/usr/lib/openssh/sftp-server -P posix-rename' })
    const session = await connect(server)
    await session.write(folder.at('file'), 'new\n')
    expect(folder.read('file')).toBe('new\n')
    expect(folder.access('file')).toBe('tester:tester 600')
    expect(folder.names()).toEqual(['file'])
  })

  const servers: Record<string, Omit<FileServerOptions, 'files'>> = {
    'has no posix-rename': {},
    'refuses to replace files': { posixRename: 'fails' },
    'refuses chmod': { refusesChmod: true, newFileMode: 0o644, posixRename: 'works' },
    'refuses chmod and gives new files other permissions': {
      refusesChmod: true,
      newFileMode: 0o600,
      posixRename: 'works',
    },
    'says nothing about permissions': {
      hidesPermissions: true,
      refusesChmod: true,
      posixRename: 'works',
    },
  }
  for (const [what, options] of Object.entries(servers)) {
    test(what, async ({ listen }) => {
      const files: Record<string, FakeFile> = { '/file': { contents: 'old contents', mode: 0o644 } }
      const session = await connect(await listen(fileServer({ files, ...options })))
      const { stat } = await session.read('/file')
      await session.write('/file', 'new', { expect: stat })
      expect(files).toEqual({ '/file': { contents: 'new', mode: 0o644 } })
    })
  }
})
