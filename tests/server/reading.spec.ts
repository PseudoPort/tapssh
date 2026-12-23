import { randomBytes } from 'node:crypto'
import { connect } from '../support/session'
import { expect, test } from '../support/test'

test('a large file arrives complete', async ({ server, folder }) => {
  const contents = randomBytes(20_000_000)
  folder.write('file', contents)
  const session = await connect(server)
  const { stat, data } = await session.read(folder.at('file'))
  expect(stat).toMatchObject({ kind: 'file', size: contents.length })
  expect(data.equals(contents)).toBe(true)
})

test('the size of a huge file is known without reading it', async ({ server, folder }) => {
  folder.sh('truncate --size 10G file')
  const session = await connect(server)
  const { stat } = await session.request<'open'>({
    type: 'sftp.open',
    handle: 'any',
    path: folder.at('file'),
  })
  expect(stat.size).toBe(10 * 1024 ** 3)
})

test('files that claim to be empty are read all the same, as under /proc', async ({ server }) => {
  const session = await connect(server)
  const { stat, data } = await session.read('/proc/self/status')
  expect(stat.size).toBe(0)
  expect(data.toString()).toContain('Uid:')
})

test('things that are not files are refused instead of read for ever', async ({
  server,
  folder,
}) => {
  folder.sh('mkfifo pipe; mkdir folder; ln -s pipe link')
  const session = await connect(server)
  for (const path of [folder.at('pipe'), folder.at('folder'), folder.at('link'), '/dev/zero']) {
    await expect(session.read(path), path).rejects.toMatchObject({ code: 'not-a-file' })
  }
  expect(await session.list(folder.path)).toContain('pipe')
})

test('a relative path starts in the home folder, and the answer says where that is', async ({
  server,
}) => {
  const session = await connect(server)
  const list = (path: string) => session.request<'list'>({ type: 'sftp.list', path })
  const home = await list('.')
  expect(home.path).toBe('/home/tester')
  expect(home.entries.map((entry) => entry.name)).toContain('.bashrc')
  expect((await list('../tester/../../etc/ssh')).path).toBe('/etc/ssh')
  await expect(list('nothing-here')).rejects.toMatchObject({ code: 'not-found' })
})

test('a link tells what it points to', async ({ server, folder }) => {
  folder.sh(
    'mkdir folder; echo x > file; mkfifo pipe; for name in folder file pipe nothing; do ln -s $name to-$name; done',
  )
  const session = await connect(server)
  const kind = async (name: string) => (await session.stat(folder.at(name))).kind
  expect(await kind('to-folder')).toBe('directory')
  expect(await kind('to-file')).toBe('file')
  expect(await kind('to-pipe')).toBe('other')
  await expect(kind('to-nothing')).rejects.toMatchObject({ code: 'not-found' })
})

test('names may have spaces, quotes and other scripts in them', async ({ server, folder }) => {
  const name = `sp ace'"#?%20 é中😀.txt`
  folder.write(name, 'odd\n')
  const session = await connect(server)
  expect(await session.list(folder.path)).toContain(name)
  expect((await session.read(folder.at(name))).data.toString()).toBe('odd\n')
})

test('files work again after the server killed its SFTP program', async ({ server, folder }) => {
  const session = await connect(server)
  await session.openShell()
  await session.list(folder.path)
  for (const pid of server.programs('sftp-server')) process.kill(pid, 'SIGKILL')
  await expect.poll(() => server.programs('sftp-server')).toEqual([])
  expect((await session.stat(folder.path)).kind).toBe('directory')
  expect(await session.run('echo still here')).toBe('still here')
})

test('an SFTP program that hangs is replaced after a minute', async ({ server, folder }) => {
  // This happens when a network drive on the server is gone.
  test.setTimeout(100_000)
  const session = await connect(server)
  await session.openShell()
  await session.list(folder.path)
  const hung = server.programs('sftp-server')
  for (const pid of hung) process.kill(pid, 'SIGSTOP')

  const requests = [session.list(folder.path), session.stat(folder.path)]
  const outcomes = Promise.allSettled(requests)
  expect(await session.run('echo the terminal goes on')).toBe('the terminal goes on')
  for (const outcome of await outcomes) {
    expect(outcome).toMatchObject({ status: 'rejected', reason: { code: 'failed' } })
  }

  expect((await session.stat(folder.path)).kind).toBe('directory')
  for (const pid of hung) process.kill(pid, 'SIGCONT')
  expect(await session.list(folder.path)).toEqual([])
})

for (const exitCode of [1, 2, 3]) {
  test(`a server without file access says so (exit code ${exitCode})`, async ({ startServer }) => {
    const session = await connect(await startServer({ sftp: `exit ${exitCode}` }))
    const listed = session.list('/')
    await expect(listed).rejects.toMatchObject({ code: 'failed' })
    await expect(listed).rejects.toThrow(/gives no access to files/)
  })
}
