import type { ServerProfile } from '@tapssh/shared'
import type { App } from '../support/app'
import { HOST, PASSWORD, USERNAME, isRunning } from '../support/machine'
import { freePort } from '../support/sshd'
import { expect, test } from '../support/test'

const quickConnect = (app: App) => app.page.getByRole('heading', { name: 'Quick connect' })

test.describe('a server that the app has not seen before', () => {
  test('has to be trusted first', async ({ app, server }) => {
    await app.startLogin({ port: server.port })
    await expect(app.trustButton).toBeVisible()
    await expect(app.tabButton('Files')).toBeDisabled()
    await app.page.reload()
    await app.trustButton.click()
    await app.prompt()
    await expect(app.tabButton('Files')).toBeEnabled()
  })

  test('can be rejected', async ({ app, server }) => {
    await app.startLogin({ port: server.port })
    await app.button('Reject').click()
    expect(await app.sessionEnded()).toMatch(/you rejected the host key/)
  })

  test('is given up when nobody answers in time', async ({ app, server }) => {
    await app.startLogin({ port: server.port })
    await expect(app.trustButton).toBeVisible()
    expect(await app.sessionEnded(40_000)).toMatch(/fingerprint not confirmed in time/i)
    await expect(app.trustButton).toBeHidden()
  })
})

test.describe('a server with another key than before', () => {
  test.use({ viewport: { width: 844, height: 390 } })

  test('gets a warning that fits on a phone in landscape', async ({ app, startServer }) => {
    const { page } = app
    const before = await startServer({ hostKeys: ['ed25519'] })
    await app.login(before)
    await app.disconnectButton.click()
    before.stop()
    const after = await startServer({ hostKeys: ['ecdsa'], port: before.port })
    await app.startLogin(after)

    const trust = app.button('Trust new key')
    for (const part of [page.getByText('Host key mismatch'), trust, app.button('Reject')]) {
      await expect(part).toBeInViewport({ ratio: 1 })
    }
    const stored = page.getByText(/^Stored \(trusted/)
    await stored.scrollIntoViewIfNeeded()
    await expect(stored).toBeInViewport({ ratio: 1 })

    await trust.click()
    await app.prompt()
    await app.disconnectButton.click()
    await app.startLogin(after)
    await app.prompt()
  })
})

test.describe('several sessions', () => {
  test('run side by side, and end one by one', async ({ app, server }) => {
    const running = (alias: string) => app.running.filter({ hasText: alias })
    await app.login({ ...server, alias: 'First' })
    const [first] = await app.run('echo $$')
    await app.tab('Connect')
    await expect(running('First')).toBeVisible()
    await app.login({ ...server, alias: 'Second' })
    await app.run('echo hi')
    await app.tab('Connect')
    await expect(app.running).toHaveCount(2)

    await running('First').getByRole('button', { name: 'Resume' }).click()
    await expect.poll(() => app.lines()).toContain(first)
    await app.tab('Connect')
    await running('Second').getByRole('button', { name: 'End' }).click()
    await expect(app.running).toHaveCount(1)
    expect(app.questions).toHaveLength(1)
    await expect.poll(() => server.connections()).toBe(1)
    await app.tab('Terminal')
    expect(await app.run('echo $$')).toEqual([first])
  })

  test('are not mixed up with the form for the next one', async ({ app, server, network }) => {
    await app.login(server)
    await app.tab('Connect')
    network.latency = 400
    await app.startLogin(server)
    await expect(app.disconnectButton.filter({ visible: true })).toBeVisible()
    await app.tab('Connect')
    await app.fillForm({ host: 'other.example', password: 'for the other one' })
    const logins = () =>
      app.received.filter((message) => message.type === 'status' && message.status === 'ready')
        .length
    await expect.poll(logins, { timeout: 20_000 }).toBeGreaterThan(1)
    await app.page.waitForTimeout(1000)
    await expect(app.field('password')).toHaveValue('for the other one')
  })
})

test.describe('Disconnect', () => {
  test('asks first', async ({ app, server }) => {
    await app.login({ ...server, alias: 'My server' })
    app.answer = false
    await app.disconnectButton.click()
    expect(app.questions).toEqual([
      { type: 'confirm', message: expect.stringContaining('Disconnect from My server?') },
    ])
    expect(await app.run('echo still here')).toEqual(['still here'])
  })

  test('ends the session with everything in it', async ({ app, server }) => {
    const program = `sleep 1000.${server.port}`
    await app.login(server)
    await app.run(`${program} &`)
    expect(isRunning(program)).toBe(true)
    await app.disconnectButton.click()
    await expect(quickConnect(app)).toBeVisible()
    await expect.poll(() => server.connections()).toBe(0)

    for (let i = 0; i < 2; i++) {
      await expect(app.running).toHaveCount(0)
      await expect(app.tabButton('Terminal')).toBeDisabled()
      await expect(app.tabButton('Files')).toBeDisabled()
      await app.page.reload()
      await expect(quickConnect(app)).toBeVisible()
    }
  })
})

test('leaving the shell ends the session, and offers a new one', async ({ app, server }) => {
  await app.login(server)
  await app.type('exit\n')
  expect(await app.sessionEnded()).toMatch(/the shell exited/)
  await app.button('Start a new connection').click()
  await expect(quickConnect(app)).toBeVisible()
})

test.describe('a login that fails', () => {
  test('is explained, and leaves the form as it was', async ({ app, server }) => {
    const form = {
      host: HOST,
      port: server.port,
      username: USERNAME,
      password: 'wrong',
      alias: 'My server',
    }
    await app.startLogin(form)
    await app.trustButton.click()
    expect(await app.sessionEnded()).toMatch(/authentication|password/i)
    await app.tab('Connect')
    await expect(app.field('Alias (optional)')).toHaveValue(form.alias)
    await expect(app.field('host.example.com')).toHaveValue(form.host)
    await expect(app.field('22')).toHaveValue(String(form.port))
    await expect(app.field('username')).toHaveValue(form.username)
    await expect(app.field('password')).toHaveValue(form.password)
    await expect(app.recent, 'only servers that let you in are listed').toHaveCount(0)

    await app.field('password').fill(PASSWORD)
    await app.connectButton.click()
    await app.prompt()
    await app.tab('Connect')
    await expect(app.field('password'), 'gone after a login').toHaveValue('')
    await expect(app.field('host.example.com')).toHaveValue(form.host)
  })

  test('because nothing answers is explained', async ({ app }) => {
    await app.startLogin({ port: await freePort() })
    expect(await app.sessionEnded()).toMatch(/connect/i)
  })

  test('because the form is wrong is explained there', async ({ app }) => {
    await app.startLogin({ host: '10.0.0.1', port: 22 })
    await expect(app.page.getByText(/private|local|blocked/i)).toBeVisible()
    await app.startLogin({ host: 'server.example', port: 99999 })
    await expect(app.page.getByText(/Port must be 1-65535/)).toBeVisible()
  })
})

test.describe('a key with a passphrase', () => {
  test('logs in, and is gone from the form afterwards', async ({ app, server }) => {
    const key = server.newKey('ed25519', 'correct horse')
    await app.login({ port: server.port, key, passphrase: 'correct horse' })
    await app.tab('Connect')
    await app.button('Private key').click()
    await expect(app.field(/BEGIN OPENSSH/)).toHaveValue('')
    await expect(app.field(/^passphrase/)).toHaveValue('')
  })

  test('says what is missing', async ({ app, server }) => {
    const key = server.newKey('ed25519', 'correct horse')
    await app.startLogin({ port: server.port, key })
    await expect(app.page.getByText(/needs its passphrase/)).toBeVisible()
    await app.startLogin({ port: server.port, key, passphrase: 'wrong' })
    await expect(app.page.getByText(/Wrong passphrase for this key/)).toBeVisible()
  })
})

test.describe('the list of recent servers', () => {
  test('has each server once', async ({ app, server }) => {
    await app.login({ ...server, alias: 'My server' })
    await app.tab('Connect')
    await expect(app.recent).toHaveCount(1)
    await app.login({ ...server, alias: '' })
    await app.tab('Connect')
    await expect(app.recent).toHaveCount(1)
    await expect(app.recent).toContainText('My server')

    await app.fillForm({ host: 'other.example', alias: '' })
    await app.button('Use').click()
    await expect(app.field('host.example.com')).toHaveValue(HOST)
    await expect(app.field('Alias (optional)')).toHaveValue('My server')
    await app.button('Remove My server').click()
    await expect(app.recent).toHaveCount(0)
  })

  test('merges the duplicates that earlier versions made', async ({ app }) => {
    const profile = (n: number, details: Partial<ServerProfile>): ServerProfile => ({
      id: `profile-${n}`,
      host: 'one.example',
      port: 22,
      username: 'me',
      authMethod: 'password',
      saveSecret: false,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      lastConnectedAt: `2026-0${n}-01T00:00:00Z`,
      ...details,
    })
    await app.remember({
      profiles: [
        profile(1, {}),
        profile(2, { alias: 'Old name' }),
        profile(3, {}),
        profile(4, { host: 'two.example' }),
      ],
    })
    await expect(app.recent).toHaveCount(2)
    await expect(app.recent.first()).toContainText('two.example')
    await expect(app.recent.last()).toContainText('Old name')
  })
})
