import { randomUUID } from 'node:crypto'
import { isRunning } from '../support/machine'
import {
  type Session,
  attach,
  connect,
  endSession,
  newSessionId,
  sessionState,
} from '../support/session'
import { expect, test } from '../support/test'

/** Attaches to a session and waits until the earlier output has arrived. */
async function reattach(id: string, query = ''): Promise<Session> {
  const session = await attach(id, query)
  await session.first('terminal.live')
  return session
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const MEGABYTE = 1024 * 1024

test('the shell always knows the size of the screen', async ({ server }) => {
  const session = await attach(await newSessionId(server))
  // Before the login is done, and twice, as a page does that loads slowly.
  session.send({ type: 'shell.start', rows: 40, cols: 80 })
  session.send({ type: 'shell.start', rows: 40, cols: 80 })
  await session.first('host.fingerprint')
  session.send({ type: 'terminal.resize', rows: 15, cols: 45 })
  await session.trustHost()
  await session.ready()
  await session.waitFor('a prompt', () => session.promptNumber())
  expect(await session.run('stty size')).toBe('15 45')

  session.send({ type: 'terminal.resize', rows: 5, cols: 30 })
  expect(await session.run('stty size')).toBe('5 30')

  session.send({ type: 'shell.start', rows: 30, cols: 90 })
  expect(await session.run('stty size')).toBe('30 90')
  expect(session.all('terminal.opened'), 'there is only one shell').toHaveLength(1)
})

test.describe('coming back to a session', () => {
  test('brings what was missed, and only that', async ({ server }) => {
    const first = await connect(server)
    expect(first.all('resumed'), 'a new session has nothing to catch up on').toEqual([])
    await first.openShell()
    await first.run('echo first')
    first.detach()

    const second = await reattach(first.id, `?since=${first.position}`)
    expect(second.output).toBe('')
    second.type('echo second\n')
    await second.printed('second')
    await second.waitFor('the prompt', () => second.promptNumber())

    const third = await reattach(first.id, `?since=${first.position}`)
    expect(third.output).toBe(second.output)
    expect(third.all('resumed')).toEqual([{ type: 'resumed', reset: false }])
  })

  test('in a new page brings everything', async ({ server }) => {
    const first = await connect(server)
    await first.openShell()
    await first.run('echo first')
    for (const position of ['', '?since=999999999', '?since=-5', '?since=nonsense']) {
      const page = await reattach(first.id, position)
      expect(page.output, position).toBe(first.output)
      expect(page.messages.map((message) => message.type)).toEqual([
        'status',
        'resumed',
        'terminal.live',
      ])
      expect(page.all('resumed')).toEqual([{ type: 'resumed', reset: true }])
    }
  })

  test('after a lot of output brings the last half megabyte', async ({ server }) => {
    const first = await connect(server)
    await first.openShell()
    await first.run(`printf '\\e[?1049h\\e[?1h'; seq 1 200000`, 30_000)

    const page = await reattach(first.id)
    expect(page.output.length).toBeGreaterThan(500_000)
    expect(page.output.length).toBeLessThan(550_000)
    expect(first.output.endsWith(page.output.slice(-400_000))).toBe(true)
    expect(page.output.slice(0, 100), 'modes that were set before that').toContain('\x1b[?1049h')
    expect(page.output.slice(0, 100)).toContain('\x1b[?1h')
    // The first line may be cut, and the prompt follows the last one.
    const numbers = page.output.split('\r\n').slice(1, -1).map(Number)
    expect(numbers).toEqual(numbers.map((_, i) => 200_000 - numbers.length + 1 + i))
  })

  test('replaces the old connection of the same page', async ({ server }) => {
    const old = await connect(server, '?view=terminal&page=one')
    await old.openShell()
    const files = await attach(old.id, '?view=files&page=one')
    const otherPage = await reattach(old.id, '?view=terminal&page=two')

    const page = await reattach(old.id, `?view=terminal&page=one&since=${old.position}`)
    old.type('echo typed-in-the-old-one\n')
    page.type('echo typed-in-the-new-one\n')
    await page.printed('typed-in-the-new-one')
    expect((await old.end()).code).toBe(4001)
    expect(page.output).not.toContain('typed-in-the-old-one')
    expect(files.closed).toBeNull()
    expect(otherPage.closed).toBeNull()
  })
})

test('one of several terminals answers for all, the one used last', async ({ server }) => {
  const one = await connect(server, '?view=terminal&page=one')
  await one.openShell()
  const two = await reattach(one.id, '?view=terminal&page=two')

  const type = async (terminal: Session, text: string, options?: { auto: boolean }) => {
    terminal.type(text, options)
    await terminal.handled()
  }
  /** Programs ask the terminal questions, such as where the cursor is. Both pages answer. */
  const bothAnswer = async () => {
    await type(two, 'B', { auto: true })
    await type(one, 'A', { auto: true })
  }
  await type(one, '1')
  await bothAnswer()
  await type(two, '2')
  await bothAnswer()
  await one.waitFor('one answer to each question', () => one.output.endsWith('$ 1A2B'))

  two.detach()
  await expect(async () => {
    await type(one, 'A', { auto: true })
    expect(one.output).toMatch(/2BA+$/)
  }, 'the one that is left takes over').toPass({ timeout: 10_000 })
})

test.describe('a page that is slow to draw', () => {
  // `seq` prints almost 8 MB then, far more than fits on the way to the page.
  const LAST = 1_000_000

  test('makes the program wait, and gets everything', async ({ server }) => {
    const session = await connect(server)
    await session.openShell()
    let drawn = session.position
    // From here on, the worker counts what this page has not drawn yet.
    session.send({ type: 'terminal.ack', bytes: 0 })
    const printing = session.run(`seq 1 ${LAST}`, 30_000)
    await session.waitFor('a megabyte', () => session.position - drawn > MEGABYTE)
    await pause(2_000)
    expect(session.position - drawn).toBeLessThan(1.5 * MEGABYTE)

    while (!session.promptNumber()) {
      session.send({ type: 'terminal.ack', bytes: session.position - drawn })
      drawn = session.position
      await pause(20)
    }
    const numbers = (await printing).split('\n')
    expect(numbers).toHaveLength(LAST)
    expect(numbers.findIndex((number, i) => number !== String(i + 1))).toBe(-1)
  })

  test('is let go after 15 seconds, and the program goes on', async ({ server, folder }) => {
    const asleep = await connect(server)
    await asleep.openShell()
    asleep.send({ type: 'terminal.ack', bytes: 0 })
    asleep.type(`seq 1 ${LAST}; touch ${folder.at('done')}\n`)
    await asleep.waitFor('a megabyte', () => asleep.position > MEGABYTE)
    await pause(2_000)
    expect(folder.names()).toEqual([])
    expect((await asleep.end(20_000)).code).toBe(4000)

    await expect.poll(() => folder.names()).toEqual(['done'])
    const page = await reattach(asleep.id)
    await page.printed(String(LAST))
  })
})

test('files only go to the connection that asked for them', async ({ server, folder }) => {
  folder.sh('echo secret > file')
  const terminal = await connect(server)
  const files = await attach(terminal.id, '?view=files')
  const otherPage = await attach(terminal.id)
  await terminal.openShell()
  await files.read(folder.at('file'))
  await files.handled()
  await terminal.run('echo hi')

  for (const session of [terminal, otherPage]) {
    await session.printed('hi')
    expect(session.all('sftp.result')).toEqual([])
    expect(session.all('pong')).toEqual([])
  }
  expect(files.output).toBe('')
  expect(files.all('terminal.opened')).toEqual([])
})

test('messages that make no sense are ignored', async ({ server }) => {
  const session = await connect(server)
  await session.openShell()
  for (const message of [
    'nonsense',
    'null',
    '5',
    '{"type":5}',
    '{"type":"terminal.input"}',
    '{"type":"terminal.input","data":{}}',
    '{"type":"shell.start"}',
    '{"type":"terminal.resize","rows":-1,"cols":"x"}',
    '{"type":"terminal.ack"}',
    '{"type":"sftp.list"}',
    '{"type":"sftp.nothing","requestId":"x"}',
  ]) {
    session.sendRaw(message)
  }
  expect(await session.run('echo still here')).toBe('still here')
  expect(session.closed).toBeNull()
})

test.describe('a session ends', () => {
  test('with everything that runs in it when someone disconnects', async ({ server }) => {
    const program = `program-${randomUUID()}`
    const session = await connect(server)
    await session.openShell()
    session.type(`exec -a ${program} sleep 1000\n`)
    await expect.poll(() => isRunning(program)).toBe(true)

    expect((await endSession(session.id)).status).toBe(200)
    expect((await session.end()).reason).toBe('client-disconnect')
    await expect.poll(() => isRunning(program)).toBe(false)
    expect(await sessionState(session.id)).toMatchObject({
      httpStatus: 410,
      closedReason: 'client-disconnect',
    })
    await expect(attach(session.id)).rejects.toThrow()
    expect((await endSession(session.id)).status, 'doing it twice is fine').toBe(200)
  })

  test('when its shell does', async ({ server }) => {
    const session = await connect(server)
    await session.openShell()
    session.type('exit 3\n')
    expect((await session.end()).reason).toBe('shell-closed')
    expect(await session.first('terminal.close')).toMatchObject({ code: 3 })
  })
})
