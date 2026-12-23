import type { KnownHost } from '@tapssh/shared'
import { sessionState } from '../support/session'
import { expect, test } from '../support/test'

const knownHosts = Array.from(
  { length: 15 },
  (_, i): KnownHost => ({
    id: `server${i}.example:22`,
    host: `server${i}.example`,
    port: 22,
    algorithm: 'ssh-ed25519',
    sha256: 'ab'.repeat(32),
    openssh: `SHA256:${'x'.repeat(43)}`,
    trustedAt: '2026-01-01T00:00:00Z',
    lastSeenAt: '2026-01-01T00:00:00Z',
  }),
)

test('every trusted server can be reached and forgotten', async ({ app }) => {
  await app.remember({ knownHosts })
  await app.openSettings()
  await expect(app.button(/^Trusted servers/)).toContainText('15 servers')
  await app.choose(/^Trusted servers/)
  await app.page.mouse.move(200, 400)
  await app.page.mouse.wheel(0, 5000)
  const last = app.page.getByRole('listitem').last()
  await expect(last.getByRole('button')).toBeInViewport({ ratio: 1 })
  await last.getByRole('button').click()
  await app.answer(/^Forget the code of server\d+\.example:22\?/, 'Forget it')
  await app.closePage()
  await expect(app.button(/^Trusted servers/)).toContainText('14 servers')
})

test('text sizes and looks are used and remembered', async ({ app, server, folder }) => {
  folder.sh('echo text > file.txt')
  const { page } = app
  const background = (selector: string) =>
    page.locator(selector).evaluate((element) => getComputedStyle(element).backgroundColor)
  const PAPER = 'rgb(255, 243, 217)'

  await app.openSettings()
  await page.getByRole('group', { name: 'Look of the terminal' }).getByText('Paper').click()
  await page.getByRole('group', { name: 'Look of the editor' }).getByText('Dark').click()
  await app.button('Larger terminal text').click()
  await app.button('Smaller editor text').click()
  await page.reload()
  await app.openSettings()
  await expect(page.locator('output')).toHaveText(['15', '12'])
  await app.closePage()

  await app.login(server)
  expect(await background('.xterm-viewport')).toBe(PAPER)
  await expect(page.locator('.xterm-rows')).toHaveCSS('font-size', '15px')
  await app.edit(folder, 'file.txt')
  expect(await background('.cm-editor')).not.toBe(PAPER)
  await expect(page.locator('.cm-editor')).toHaveCSS('font-size', '12px')
})

test('the second row of keys can be arranged', async ({ app, server }) => {
  const { page } = app
  /** The keys that were chosen, in their order. */
  const labels = async () => {
    const all = await app.dialog.getByRole('button', { name: /, chosen$/ }).allTextContents()
    return all.join(' ')
  }
  await app.openSettings('Key bar')
  const usual = await labels()
  expect(usual).toMatch(/^\| \/ - ~/)

  await app.choose('F5')
  await app.choose('Pipe, chosen')
  await app.choose('Move right')
  await app.choose('Slash, chosen')
  await app.choose('Remove')
  expect(await labels()).toBe(`${usual.replace('| / -', '| -')} F5`)
  await page.reload()

  await app.login(server)
  await expect(app.key('Pipe')).toBeVisible()
  await expect(app.key('Slash')).toHaveCount(0)
  const before = app.sent.length
  await app.key('F5').click()
  await expect.poll(() => app.typed(before)).toBe('\x1b[15~')

  await app.openSettings('Key bar')
  await app.choose('Start over')
  expect(await labels()).toBe(usual)
})

test.describe('on a small phone', () => {
  test.use({ viewport: { width: 360, height: 500 } })

  test('the list of servers can be scrolled to its end', async ({ app }) => {
    await app.remember({
      profiles: Array.from({ length: 8 }, (_, i) => ({
        id: `profile-${i}`,
        host: `server${i}.example`,
        port: 22,
        username: 'me',
        authMethod: 'password',
        saveSecret: false,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        lastConnectedAt: '2026-01-01T00:00:00Z',
      })),
    })
    await expect(app.servers).toHaveCount(8)
    await app.page.mouse.move(200, 300)
    await app.page.mouse.wheel(0, 5000)
    await expect(app.servers.last()).toBeInViewport({ ratio: 1 })
    await expect(app.newServerButton).toBeInViewport({ ratio: 1 })
  })
})

test.describe('Erase everything here', () => {
  test('ends the sessions and leaves nothing behind', async ({ app, server, folder }) => {
    folder.sh('echo original > file.txt')
    await app.login(server)
    const id = await app.sessionId()
    await app.edit(folder, 'file.txt')
    await app.append('private')
    const stored = () =>
      app.page.evaluate(() =>
        JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
      )
    await expect.poll(stored).toContain('private')

    await app.openSettings()
    await app.choose(/^Erase everything here/)
    await expect(app.question('Erase everything here?')).toContainText('ends your running sessions')
    await app.answer('Erase everything here?', 'Cancel')
    expect(await sessionState(id)).toMatchObject({ status: 'ready' })

    await app.choose(/^Erase everything here/)
    await app.answer('Erase everything here?', 'Erase everything')
    await expect(app.page.getByText('Everything is erased')).toBeVisible()
    await expect(app.button('Add your first server')).toBeVisible()
    await expect.poll(() => sessionState(id)).toMatchObject({ httpStatus: 410 })
    await app.page.waitForTimeout(700)
    expect(await stored()).not.toContain(id)
    expect(await stored()).not.toContain('private')

    await app.newServerButton.click()
    await expect(app.field('Host')).toHaveValue('')
    await app.closePage()
    await app.openSettings()
    await expect(app.button(/^Trusted servers/)).toContainText('0 servers')
  })

  test('says so when the sessions cannot be ended', async ({ app, server, network }) => {
    await app.login(server)
    await app.openSettings()
    network.goAway()
    await app.choose(/^Erase everything here/)
    await app.answer('Erase everything here?', 'Erase everything')
    const answer = app.question('Erased, but sessions may go on')
    await expect(answer).toContainText('could not be reached', { timeout: 15_000 })
    await expect(answer).toContainText('after 2 hours')
  })
})
