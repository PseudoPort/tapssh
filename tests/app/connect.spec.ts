import type { ServerProfile } from '@tapssh/shared'
import { silentServer } from '../support/fake-servers'
import { HOST, PASSWORD, USERNAME, isRunning, sh } from '../support/machine'
import { freePort } from '../support/sshd'
import { expect, test } from '../support/test'

test.describe('a server that the app has not seen before', () => {
  test('has to be trusted first, by its own code', async ({ app, server }) => {
    await app.startLogin({ port: server.port, name: 'My server' })
    await expect(app.trustButton).toBeVisible()
    const code = await app.dialog.getByText(/^SHA256: /).innerText()
    const codes = sh('for key in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf $key; done')
    expect(codes).toContain(code.replaceAll(' ', ''))
    await expect(app.page.locator('.xterm')).toHaveCount(0)

    // A phone may forget the page while someone looks up the code.
    await app.page.reload()
    await app.trustButton.click()
    await app.prompt()
    await app.home()
    await app.button('More for My server').click()
    await app.choose('Open a second session')
    await app.field('Password').fill(PASSWORD)
    await app.connectButton.click()
    await app.prompt()
  })

  test('can be turned down', async ({ app, server }) => {
    await app.startLogin({ port: server.port, name: 'My server' })
    await expect(app.trustButton).toBeVisible()
    await app.choose('Cancel')
    await expect(app.field(/^Name/)).toHaveValue('My server')
    await expect(app.field('Password')).toHaveValue(PASSWORD)
    await expect.poll(() => server.connections()).toBe(0)
    await app.closePage()
    await expect(app.servers).toHaveCount(0)
  })

  test('is given up when nobody answers in time', async ({ app, server }) => {
    await app.startLogin({ port: server.port })
    await expect(app.trustButton).toBeVisible()
    await expect(app.page.getByText(/^Waiting 2\d more seconds/)).toBeVisible()
    expect(await app.loginProblem(40_000)).toBe('Nobody confirmed the code in time.')
    await expect(app.trustButton).toBeHidden()
    await app.choose('Try again')
    await app.trustButton.click()
    await app.prompt()
  })
})

test.describe('a server with another key than before', () => {
  test.use({ viewport: { width: 844, height: 390 } })

  test('gets a warning that fits on a phone on its side', async ({ app, startServer }) => {
    const { page } = app
    const before = await startServer({ hostKeys: ['ed25519'] })
    await app.login({ ...before, port: before.port, name: 'My server' })
    await app.disconnect()
    before.stop()
    const after = await startServer({ hostKeys: ['ecdsa'], port: before.port })
    const signIn = async () => {
      await app.servers.getByRole('button').first().click()
      await app.field('Password').fill(PASSWORD)
      await app.connectButton.click()
    }

    await signIn()
    const stop = app.button('Stop here')
    const trust = app.button('I reinstalled it, trust the new code')
    const title = page.getByRole('heading', { name: 'This server is not the one you trusted' })
    for (const part of [title, stop, trust]) await expect(part).toBeInViewport({ ratio: 1 })
    const codes = page.getByText(/^SHA256: /)
    await expect(codes).toHaveCount(2)
    await codes.last().scrollIntoViewIfNeeded()
    await expect(codes.last()).toBeInViewport({ ratio: 1 })
    await stop.click()
    await expect.poll(() => after.connections()).toBe(0)
    expect(after.log).not.toContain('assword')

    await signIn()
    await trust.click()
    await app.prompt()
    await app.disconnect()
    await signIn()
    await app.prompt()
  })
})

test.describe('several sessions', () => {
  test('run side by side, and end one by one', async ({ app, server, startServer }) => {
    const other = await startServer({})
    const running = (name: string) => app.running.filter({ hasText: name })
    await app.login({ port: server.port, name: 'First' })
    const [first] = await app.run('echo $$')
    await app.home()
    await expect(running('First')).toBeVisible()
    await expect(app.servers).toHaveCount(0)
    await app.login({ port: other.port, name: 'Second' })
    await app.run('echo hi')

    // The name in the header leads from one to the other.
    await app.openSessionMenu()
    await app.choose(/^First/)
    await expect.poll(() => app.lines()).toContain(first)
    await app.home()
    await expect(app.running).toHaveCount(2)

    await app.button('More for Second').click()
    await app.choose(/^End this session/)
    await app.answer('End the session on Second?', 'End session')
    await expect(app.running).toHaveCount(1)
    await expect(app.servers).toHaveCount(1)
    await expect.poll(() => other.connections()).toBe(0)
    await app.continue('First')
    expect(await app.run('echo $$')).toEqual([first])
  })

  test('can be on the same server', async ({ app, server }) => {
    await app.login({ port: server.port, name: 'My server' })
    const [first] = await app.run('echo $$')
    await app.home()
    await app.button('More for My server').click()
    await app.choose('Open a second session')
    await app.field('Password').fill(PASSWORD)
    await app.connectButton.click()
    await app.prompt()
    expect(await app.run('echo $$')).not.toEqual([first])
    await app.home()
    await expect(app.running).toHaveCount(2)
    await expect(app.servers).toHaveCount(0)
    expect(server.connections()).toBe(2)
  })
})

test.describe('the form for a new server', () => {
  test('understands what people copy from their provider', async ({ app }) => {
    await app.newServerButton.click()
    const address = app.field('Address or ssh command')
    const parts = [app.field('User'), app.field('Host'), app.field('Port')]
    for (const [copied, ...expected] of [
      ['root@203.0.113.10', 'root', '203.0.113.10', ''],
      ['ssh -p 2222 deploy@shop.example', 'deploy', 'shop.example', '2222'],
      ['ssh deploy@shop.example -A -p2222', 'deploy', 'shop.example', '2222'],
      ['ssh deploy@shop.example uptime -p', 'deploy', 'shop.example', ''],
      ['ssh -i ~/.ssh/key -l admin shop.example', 'admin', 'shop.example', ''],
      ['ssh://me@shop.example:2022/', 'me', 'shop.example', '2022'],
      ['me@[2001:db8::5]:2022', 'me', '2001:db8::5', '2022'],
    ]) {
      await address.fill(copied!)
      for (const [i, part] of parts.entries()) await expect(part, copied).toHaveValue(expected[i]!)
    }
    await app.field('Port').fill('22')
    await expect(address).toHaveValue('me@2001:db8::5')
    await app.field('Host').fill('shop.example')
    await app.field('Port').fill('2200')
    await expect(address).toHaveValue('me@shop.example:2200')
  })

  test('says what is missing or wrong', async ({ app }) => {
    await app.newServerButton.click()
    const problem = async (text: string | RegExp) => {
      await app.connectButton.click()
      await expect(app.dialog.getByRole('alert')).toHaveText(text)
    }
    await problem(/^Type the address of your server/)
    await app.fillForm({ host: 'server.example' })
    await expect(app.dialog.getByRole('alert')).toHaveCount(0)
    await problem('Who signs in there? Type it as root@server.example.')
    await app.fillForm({ username: 'me', port: 99999 })
    await problem('The port is a number from 1 to 65535.')
    await app.fillForm({ port: 22 })
    await problem('Type the password first.')
    await app.choose('Private key')
    await problem('Choose the file of your key, or paste it.')
  })

  test('waits while someone logs in to another server', async ({ app, server }) => {
    await app.login({ port: server.port, name: 'My server' })
    await app.disconnect()
    await app.newServerButton.click()
    await expect(app.field('Host'), 'gone after a login').toHaveValue('')
    await app.fillForm({ host: 'other.example', password: 'for the other one' })
    await app.closePage()
    await app.loginAgain('My server')
    await app.home()
    await app.newServerButton.click()
    await expect(app.field('Host')).toHaveValue('other.example')
    await expect(app.field('Password')).toHaveValue('for the other one')
  })
})

test.describe('Disconnect', () => {
  test('asks first', async ({ app, server }) => {
    await app.login({ port: server.port, name: 'My server' })
    await app.pressDisconnect()
    await app.answer('End the session on My server?', 'Cancel')
    expect(await app.run('echo still here')).toEqual(['still here'])
  })

  test('ends the session with everything in it', async ({ app, server }) => {
    const program = `sleep 1000.${server.port}`
    await app.login({ port: server.port })
    await app.run(`${program} &`)
    expect(isRunning(program)).toBe(true)
    await app.disconnect()
    await expect(app.servers).toHaveCount(1)
    await expect.poll(() => server.connections()).toBe(0)
    await expect.poll(() => isRunning(program)).toBe(false)

    await app.page.reload()
    await expect(app.servers).toHaveCount(1)
    await expect(app.running).toHaveCount(0)
    await expect(app.page.locator('.xterm')).toHaveCount(0)
  })
})

test('leaving the shell ends the session, and offers a new one', async ({ app, server }) => {
  await app.login({ port: server.port, name: 'My server' })
  await app.type('echo bye; exit\n')
  expect(await app.sessionEnded()).toMatch(
    /^The shell exited at \d\d:\d\d\. The text above stays until you leave\.$/,
  )
  expect(await app.lines()).toContain('bye')
  await app.button('Connect again').click()
  await app.field('Password').fill(PASSWORD)
  await app.connectButton.click()
  await app.prompt()
  expect(await app.lines()).not.toContain('bye')

  await app.type('exit\n')
  await app.sessionEnded()
  await app.button('Servers').click()
  await expect(app.servers).toHaveCount(1)
})

test.describe('a login that fails', () => {
  test('because of the password can be tried again right there', async ({ app, server }) => {
    await app.startLogin({ port: server.port, password: 'wrong', name: 'My server' })
    await app.trustButton.click()
    expect(await app.loginProblem()).toMatch(/refused this password/)
    await expect(app.field('Password'), 'what was typed stays').toHaveValue('wrong')
    await app.choose('Cancel')

    // The form is still there too.
    for (const [label, value] of [
      ['User', USERNAME],
      ['Host', HOST],
      ['Port', String(server.port)],
      ['Password', 'wrong'],
      [/^Name/, 'My server'],
    ] as const) {
      await expect(app.field(label)).toHaveValue(value)
    }
    await app.closePage()
    await expect(app.servers, 'only servers that let you in are listed').toHaveCount(0)

    await app.newServerButton.click()
    await app.connectButton.click()
    await app.loginProblem()
    await app.field('Password').fill(PASSWORD)
    await app.connectButton.click()
    await app.prompt()
    await app.home()
    await expect(app.running).toContainText('My server')
  })

  test('because nothing answers leads back to the address', async ({ app }) => {
    const port = await freePort()
    await app.startLogin({ port })
    expect(await app.loginProblem()).toContain(`Nothing answers at ${HOST}, port ${port}.`)
    await app.choose('Change address')
    await expect(app.field('Port')).toHaveValue(String(port))
  })

  test('because the connection to TapSSH breaks says so', async ({ app, server, network }) => {
    network.breakOff()
    await app.startLogin(server)
    expect(await app.loginProblem()).toMatch(/TapSSH could not be reached/)
    await app.choose('Try again')
    await app.trustButton.click()
    await app.prompt()
  })

  test('because the address is private says so', async ({ app }) => {
    await app.startLogin({ host: '10.0.0.1', port: 22 })
    expect(await app.loginProblem()).toMatch(/inside a private network/)
  })

  test('because the server says nothing does not have to be waited for', async ({
    app,
    listen,
  }) => {
    const { port } = await listen(silentServer())
    await app.startLogin({ port })
    await expect(app.page.getByText('Looking for the server')).toBeVisible()
    await app.choose('Cancel')
    await expect(app.field('Port')).toHaveValue(String(port))
    await app.page.waitForTimeout(1000)
    await expect(app.page.getByRole('dialog')).toHaveCount(1)
  })
})

test.describe('a key with a passphrase', () => {
  test('logs in, and is gone from the form afterwards', async ({ app, server }) => {
    const key = server.newKey('ed25519', 'correct horse')
    await app.login({ port: server.port, key, passphrase: 'correct horse' })
    await app.home()
    await app.newServerButton.click()
    await app.choose('Private key')
    await expect(app.dialog.getByText(/is ready/)).toHaveCount(0)
    await expect(app.field(/^Passphrase/)).toHaveValue('')
  })

  test('says what is missing', async ({ app, server }) => {
    const key = server.newKey('ed25519', 'correct horse')
    await app.startLogin({ port: server.port, key })
    expect(await app.loginProblem()).toMatch(/needs its passphrase/)
    await app.field(/^Passphrase/).fill('wrong')
    await app.connectButton.click()
    await expect(app.dialog.getByRole('alert')).toHaveText(/Wrong passphrase for this key/)
    await app.field(/^Passphrase/).fill('correct horse')
    await app.connectButton.click()
    await app.trustButton.click()
    await app.prompt()
  })

  test('may get its passphrase before its file is read', async ({ app, server }) => {
    await app.page.evaluate(() => {
      const { text } = Blob.prototype
      Blob.prototype.text = function () {
        return new Promise((resolve) => {
          Object.assign(window, { read: () => resolve(text.call(this)) })
        })
      }
    })
    await app.newServerButton.click()
    await app.fillForm({ host: HOST, port: server.port, username: USERNAME })
    await app.choose('Private key')
    await app.pickKey(server.newKey('ed25519', 'correct horse'))
    await app.field(/^Passphrase/).fill('correct horse')
    await app.page.evaluate(() => (window as unknown as { read: () => void }).read())
    await expect(app.dialog.getByText(/^id_ed25519 is ready, \d+ B$/)).toBeVisible()
    await app.connectButton.click()
    await app.trustButton.click()
    await app.prompt()
  })

  test('says when its file cannot be read', async ({ app }) => {
    await app.page.evaluate(() => {
      Blob.prototype.text = async () => {
        throw new DOMException('The file could not be read', 'NotReadableError')
      }
    })
    await app.newServerButton.click()
    await app.choose('Private key')
    await app.pickKey('')
    await expect(app.dialog.getByRole('alert')).toHaveText('This file can’t be read.')
  })

  test('can be pasted', async ({ app, server }) => {
    await app.newServerButton.click()
    await app.choose('Private key')
    await app.copy('ssh-ed25519 AAAAC3Nza me@laptop')
    await app.choose('Paste')
    await expect(app.dialog.getByRole('alert')).toHaveText(/public half of a key/)
    await app.copy(server.newKey('ed25519'))
    await app.choose('Paste')
    await expect(app.dialog.getByText(/^The key is ready, \d+ B$/)).toBeVisible()
    await app.fillForm({ host: HOST, port: server.port, username: USERNAME })
    await app.connectButton.click()
    await app.trustButton.click()
    await app.prompt()
  })
})

test.describe('the list of servers', () => {
  const profile = (n: number, details: Partial<ServerProfile>): ServerProfile => ({
    id: `profile-${n}`,
    host: 'one.example',
    port: 22,
    username: 'me',
    authMethod: 'password',
    saveSecret: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    lastConnectedAt: `2026-01-0${n}T00:00:00Z`,
    ...details,
  })

  test('has each server once, and keeps its name', async ({ app, server }) => {
    await app.login({ port: server.port, name: 'My server' })
    await app.disconnect()
    await expect(app.servers).toHaveCount(1)
    await app.login({ port: server.port })
    await app.disconnect()
    await expect(app.servers).toHaveCount(1)
    await expect(app.servers).toContainText('My server')
    await expect(app.servers).toContainText(`${USERNAME}@${HOST}:${server.port}`)
  })

  test('merges the duplicates that earlier versions made', async ({ app }) => {
    await app.remember({
      profiles: [
        profile(1, {}),
        profile(2, { alias: 'Old name' }),
        profile(3, {}),
        profile(4, { host: 'two.example' }),
      ],
    })
    await expect(app.servers).toHaveCount(2)
    await expect(app.servers.first()).toContainText('two.example')
    await expect(app.servers.last()).toContainText('Old name')
  })

  test('can be searched, changed and shortened', async ({ app }) => {
    await app.remember({
      profiles: [
        profile(1, { alias: 'Shop' }),
        profile(2, { alias: 'Blog', host: 'two.example' }),
        profile(3, { host: 'three.example' }),
      ],
    })
    await expect(app.servers).toHaveCount(3)
    const search = app.page.getByLabel('Search servers')
    await search.fill('sho')
    await expect(app.servers).toHaveText(/Shop/)
    await search.fill('TWO.ex')
    await expect(app.servers).toHaveText(/Blog/)
    await search.fill('nowhere')
    await expect(app.page.getByText('No server here is called “nowhere”.')).toBeVisible()
    await search.fill('')

    await app.button('More for Shop').click()
    await app.choose('Change name or address')
    await expect(app.field('Address or ssh command')).toHaveValue('me@one.example')
    await app.field(/^Name/).fill('Store')
    await app.closePage()
    await app.answer('Discard your changes?', 'Cancel')
    await app.field('Port').fill('2222')
    await app.choose('Save')
    await expect(app.servers.filter({ hasText: 'Store' })).toContainText('me@one.example:2222')

    await app.button('More for Store').click()
    await app.choose('Remove from the list')
    await app.answer('Remove Store from the list?', 'Remove')
    await expect(app.servers).toHaveCount(2)
    await app.page.reload()
    await expect(app.servers).toHaveCount(2)
  })
})
