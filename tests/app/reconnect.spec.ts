import type { App } from '../support/app'
import type { Network } from '../support/network'
import { attach, endSession, sessionState } from '../support/session'
import { expect, test } from '../support/test'

// Asks the terminal where the cursor is, and tells how long the answer was.
const ASK = `printf '\\e[6n'; IFS= read -t 15 -rsdR answer; echo "\${#answer} characters"`
const ANSWERED = /^[4-9] characters$/

test.beforeEach(async ({ app, server }) => {
  await app.login(server)
})

const count = async (app: App, line: string) =>
  (await app.lines()).filter((shown) => shown === line).length

/** Waits until the terminal has caught up once more after `action`. */
async function untilResumed(app: App, action: () => void | Promise<void>) {
  const before = app.timesResumed()
  await action()
  await expect.poll(() => app.timesResumed()).toBeGreaterThan(before)
  await expect(app.offline).toBeHidden()
}

/** The network is away until the app waits for 8 seconds, as it does after its second attempt. */
async function longBreak(app: App, network: Network) {
  let attempts = 0
  app.page.on('websocket', () => attempts++)
  network.goAway()
  await expect.poll(() => attempts, { timeout: 30_000 }).toBe(2)
  await expect(app.tryNowButton).toBeEnabled()
  network.comeBack()
}

test.describe('after the connection drops', () => {
  test('the session comes back by itself, with everything on the screen once', async ({
    app,
    network,
  }) => {
    await app.run('echo only once')
    for (let i = 0; i < 3; i++) await untilResumed(app, () => network.cut())
    expect(await count(app, 'only once')).toBe(1)
    expect(await app.run('echo still here')).toEqual(['still here'])
  })

  test('it keeps trying until there is a network', async ({ app, network }) => {
    network.goAway()
    await expect(app.offline).toBeVisible({ timeout: 15_000 })
    await expect(app.offline).toContainText('It keeps running for 2 hours')
    await app.page.waitForTimeout(3000)
    await expect(app.offline, 'also while it tries again').toBeVisible()
    await untilResumed(app, () => network.comeBack())
    expect(await app.run('echo back')).toEqual(['back'])
  })

  test('Try now does not wait for the next attempt', async ({ app, network }) => {
    await longBreak(app, network)
    const since = Date.now()
    await untilResumed(app, () => app.tryNowButton.click())
    expect(Date.now() - since).toBeLessThan(3000)
  })

  test('it leaves a page alone that nobody looks at', async ({ app, network }) => {
    const { page } = app
    const show = (state: 'visible' | 'hidden') =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'visibilityState', { value, configurable: true })
      }, state)
    network.goAway()
    await expect(app.offline).toBeVisible({ timeout: 15_000 })
    await show('hidden')
    let attempts = 0
    page.on('websocket', () => attempts++)
    await page.waitForTimeout(2500) // An attempt may have been on its way.
    network.comeBack()
    attempts = 0
    await page.waitForTimeout(5000)
    expect(attempts).toBe(0)
    await show('visible')
    await untilResumed(app, () => app.lookAgain())
  })

  test('output from the meantime arrives, without gaps or repeats', async ({ app, network }) => {
    await app.type('clear; for i in $(seq 1 30); do echo line-$i; sleep 0.1; done\n')
    await expect.poll(() => app.lines()).toContain('line-3')
    network.goAway()
    await app.page.waitForTimeout(4000)
    network.comeBack()
    await expect.poll(() => app.lines(), { timeout: 15_000 }).toContain('line-30')
    const lines = (await app.lines()).filter((line) => line.startsWith('line-'))
    expect(lines).toEqual(Array.from({ length: 30 }, (_, i) => `line-${i + 1}`))
  })

  test('earlier output can still be scrolled back to', async ({ app, network }) => {
    const scrollsToTheTop = async () => {
      await app.page.locator('.xterm-screen').hover()
      await expect
        .poll(async () => {
          await app.page.mouse.wheel(0, -5000)
          return app.lines()
        })
        .toContain('line-1')
    }
    await app.run('for i in $(seq 1 900); do echo line-$i; done')
    await untilResumed(app, () => network.cut())
    await scrollsToTheTop()
    await app.type('x')
    await expect
      .poll(async () => (await app.lines()).at(-1), 'typing goes back to the prompt')
      .toMatch(/\$ x$/)

    await app.page.reload()
    await expect.poll(async () => (await app.lines()).at(-1)).toMatch(/\$ x$/)
    await scrollsToTheTop()
    await app.tab('Files')
    await app.tab('Terminal')
    await expect.poll(() => app.lines()).toContain('line-1')
  })

  test('the key bar is out of use', async ({ app, network }) => {
    network.goAway()
    await expect(app.offline).toBeVisible({ timeout: 15_000 })
    for (const key of ['Esc', 'Ctrl', 'Up', 'Paste', 'Pipe']) {
      await expect(app.key(key)).toBeDisabled()
    }
    await app.key('Ctrl').dispatchEvent('click')
    await expect(app.key('Ctrl')).toHaveAttribute('aria-pressed', 'false')
    network.comeBack()
    await expect(app.key('Esc')).toBeEnabled()
    await expect(app.key('Pipe')).toBeEnabled()
  })

  test('a program that asked the terminal something gets its answer', async ({ app, network }) => {
    await app.type(`clear; sleep 2; ${ASK}\n`)
    await expect.poll(() => app.lines(), 'it runs').toEqual([])
    network.goAway()
    await app.page.waitForTimeout(3000)
    network.comeBack()
    await expect.poll(async () => (await app.lines())[0], { timeout: 15_000 }).toMatch(ANSWERED)
  })
})

test.describe('coming back to the page', () => {
  test('does not wait for the next attempt either', async ({ app, network }) => {
    await longBreak(app, network)
    const since = Date.now()
    await untilResumed(app, () => app.lookAgain())
    expect(Date.now() - since).toBeLessThan(3000)
    expect(await app.run('echo back')).toEqual(['back'])
  })

  test('replaces a connection that turns out to be dead', async ({ app, network }) => {
    const before = app.timesResumed()
    await app.lookAgain()
    expect(app.sent.at(-1)).toEqual({ type: 'ping' })
    network.cut()
    await expect.poll(() => app.timesResumed()).toBeGreaterThan(before)
    await expect(app.offline).toBeHidden()
  })

  test('replaces a connection that went silent, and what got stuck in it never runs', async ({
    app,
    folder,
    network,
  }) => {
    await app.run(`cd ${folder.path}`)
    const before = app.timesResumed()
    network.freeze()
    await app.type('echo stuck >> log\n')
    await app.page.waitForTimeout(300)
    await app.lookAgain()
    await expect.poll(() => app.timesResumed()).toBeGreaterThan(before)
    await app.run('echo typed again >> log')
    network.thaw()
    await app.page.waitForTimeout(1500)
    expect(folder.read('log')).toBe('typed again\n')
  })
})

test.describe('a refresh', () => {
  test('shows the screen as it was, and types nothing by itself', async ({ app }) => {
    // Programs that asked the terminal something must not be answered again.
    expect(await app.run(ASK)).toEqual([expect.stringMatching(ANSWERED)])
    const screen = await app.lines()
    const before = app.sent.length
    await app.page.reload()
    await expect.poll(() => app.lines()).toEqual(screen)
    await app.page.waitForTimeout(700)
    expect(app.typed(before)).toBe('')
  })

  test('draws a program that fills the screen again', async ({ app }) => {
    await app.type('clear; seq 1 300 | less\n')
    await expect.poll(async () => (await app.lines()).at(-1)).toBe(':')
    const screen = await app.lines()
    await app.page.reload()
    await expect.poll(() => app.lines()).toEqual(screen)
    await app.type('q')
    await app.prompt()

    await app.type('clear; top -d 1\n')
    await expect.poll(async () => (await app.lines())[0]).toMatch(/^top - /)
    await app.page.reload()
    await expect.poll(async () => (await app.lines())[0]).toMatch(/^top - /)
    expect((await app.lines()).join('\n')).toContain('PID')
  })

  test('while there is a lot to catch up on loses nothing that is typed or pasted', async ({
    app,
    folder,
    network,
  }) => {
    await app.run(`cd ${folder.path}; head -c 450000 /dev/urandom | base64`, 20_000)
    const caughtUp = () => app.received.filter((message) => message.type === 'terminal.live').length
    const [live, resumed] = [caughtUp(), app.timesResumed()]
    network.rate = 1_600_000
    await app.page.reload()
    await expect.poll(() => app.timesResumed()).toBeGreaterThan(resumed)

    await app.type('touch typed\n')
    await app.copy('touch pasted')
    await app.pasteButton.click()
    expect(caughtUp(), 'this was still before the end').toBe(live)
    await expect.poll(caughtUp, { timeout: 30_000 }).toBeGreaterThan(live)
    network.rate = 0
    await expect.poll(async () => (await app.lines()).at(-1)).toContain('touch pasted')
    await app.type('\n')
    await expect.poll(() => folder.names()).toEqual(['pasted', 'typed'])
  })

  test('without a network keeps the session', async ({ app }) => {
    await app.run('echo before')
    const { page } = app
    let blocked = true
    await page.route('**/api/sessions/**', (route) => (blocked ? route.abort() : route.continue()))
    await page.routeWebSocket('**/ws/session/**', (socket) =>
      blocked ? void socket.close() : void socket.connectToServer(),
    )
    await page.reload()
    await expect(app.offline).toBeVisible({ timeout: 15_000 })
    blocked = false
    await expect.poll(() => app.lines()).toContain('before')
    await app.prompt()
  })
})

test.describe('a session that has ended', () => {
  test('says so at once', async ({ app }) => {
    await endSession(await app.sessionId())
    expect(await app.sessionEnded()).toMatch(/^It was disconnected at \d\d:\d\d\./)
  })

  test('says so after a refresh, and is not offered any more', async ({ app, network }) => {
    network.goAway()
    await endSession(await app.sessionId())
    network.comeBack()
    await app.page.reload()
    await app.sessionEnded()
    await app.home()
    await expect(app.running).toHaveCount(0)
  })

  test('says so even if the server never heard of it', async ({ app }) => {
    await app.page.evaluate(() => {
      const key = 'tapssh.session.v1'
      const session = JSON.parse(sessionStorage.getItem(key)!)
      sessionStorage.setItem(key, JSON.stringify({ ...session, sessionId: 'a'.repeat(64) }))
    })
    await app.page.reload()
    await app.sessionEnded()
  })
})

test.describe('two browser tabs', () => {
  test('can share a session', async ({ app }) => {
    await app.run('echo from the first')
    const second = await app.openTab()
    await second.continue('tester@testbox')
    await expect.poll(() => second.lines()).toContain('from the first')

    await second.run('echo from the second')
    await expect.poll(() => count(app, 'from the second')).toBe(1)
    await second.page.close()
    expect(await app.run('echo still here')).toEqual(['still here'])
  })

  test('give one answer when a program asks the terminal something', async ({ app }) => {
    const second = await app.openTab()
    await second.continue('tester@testbox')
    await second.prompt()
    expect(await app.run(ASK)).toEqual([expect.stringMatching(ANSWERED)])
    await app.page.waitForTimeout(500)
    // Another answer would show up after the prompt.
    expect(await app.promptNumber()).not.toBeNull()
  })
})

test.describe('an answer that breaks off', () => {
  test('does not end the session on the screen', async ({ app, network }) => {
    network.breakOff()
    await untilResumed(app, () => network.cut())
    expect(await app.run('echo still here')).toEqual(['still here'])
  })

  test('does not take a session off the list', async ({ app, network }) => {
    network.breakOff()
    const brokenOff = app.page.waitForEvent('requestfailed')
    await app.home()
    expect((await brokenOff).url()).toContain('/state')
    await app.page.waitForTimeout(500)
    await app.continue('tester@testbox')
    expect(await app.run('echo still here')).toEqual(['still here'])
  })
})

test.describe('without a network', () => {
  test('Disconnect says that the session is still running', async ({ app, network }) => {
    const id = await app.sessionId()
    network.goAway()
    await app.disconnect()
    await app.answer('The session is still running', 'OK')
    expect(await sessionState(id)).toMatchObject({ status: 'ready' })
    await untilResumed(app, () => network.comeBack())
    expect(await app.run('echo still here')).toEqual(['still here'])
  })

  test('so does ending it from the list, where it stays', async ({ app, network }) => {
    const id = await app.sessionId()
    await app.home()
    await expect(app.running).toHaveCount(1)
    network.goAway()
    await app.running.getByRole('button', { name: /^More for / }).click()
    await app.choose(/^End this session/)
    await app.answer(/^End the session on/, 'End session')
    await app.answer('The session is still running', 'OK')
    await expect(app.running).toHaveCount(1)
    expect(await sessionState(id)).toMatchObject({ status: 'ready' })
  })
})

test('Disconnect shows that it is busy, and ends the session', async ({ app, network }) => {
  const id = await app.sessionId()
  network.latency = 1000
  await app.disconnect()
  const busy = app.page.getByText('Ending the session on tester@testbox…')
  await expect(busy).toBeVisible()
  await expect(app.servers).toHaveCount(1, { timeout: 15_000 })
  await expect(busy).toBeHidden()
  await expect(app.running).toHaveCount(0)
  expect(await sessionState(id)).toMatchObject({ httpStatus: 410 })
  await expect(attach(id)).rejects.toThrow()
})
