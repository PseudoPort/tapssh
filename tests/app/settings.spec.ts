import type { KnownHost } from '@tapssh/shared'
import { sessionState } from '../support/session'
import { expect, test } from '../support/test'

const knownHosts = Array.from({ length: 15 }, (_, i): KnownHost => ({
  id: `server${i}.example:22`,
  host: `server${i}.example`,
  port: 22,
  algorithm: 'ssh-ed25519',
  sha256: 'ab'.repeat(32),
  openssh: `SHA256:${'x'.repeat(43)}`,
  trustedAt: '2026-01-01T00:00:00Z',
  lastSeenAt: '2026-01-01T00:00:00Z',
}))

test('every row can be reached and used', async ({ app }) => {
  const { page } = app
  await app.remember({ knownHosts })
  await app.tab('Settings')
  await expect(page.getByText('server0.example:22')).toBeVisible()
  await page.mouse.move(200, 400)
  await page.mouse.wheel(0, 5000)
  const larger = app.button('Larger editor text')
  await expect(larger).toBeInViewport({ ratio: 1 })
  await larger.click()
  await expect(page.getByText('14px').last()).toBeVisible()

  await app.button('Forget').first().click()
  await expect(page.getByText(/Trusted hosts: 14/)).toBeVisible()
})

test.describe('on a small phone', () => {
  test.use({ viewport: { width: 390, height: 500 } })

  test('the Connect screen can be scrolled to its end', async ({ app, server }) => {
    await app.login(server)
    await app.tab('Connect')
    await app.page.mouse.move(200, 200)
    await app.page.mouse.wheel(0, 5000)
    await expect(app.button('Use')).toBeInViewport({ ratio: 1 })
  })
})

test('logins are counted', async ({ app, server }) => {
  await app.login(server)
  await app.tab('Connect')
  await app.login(server)
  await app.tab('Settings')
  await expect(app.page.getByText(/Logins recorded:/)).toHaveText(
    'Profiles: 1 · Logins recorded: 2 · Trusted hosts: 1',
  )
})

test.describe('Erase local data', () => {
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

    await app.tab('Settings')
    app.answer = false
    await app.button('Erase local data').click()
    expect(app.questions.at(-1)!.message).toContain('ends your running SSH sessions')
    expect(await sessionState(id)).toMatchObject({ status: 'ready' })

    app.answer = true
    await app.button('Erase local data').click()
    await expect(app.page.getByText(/Trusted hosts: 0/)).toBeVisible()
    await expect.poll(() => sessionState(id)).toMatchObject({ httpStatus: 410 })
    await app.page.waitForTimeout(700)
    expect(await stored()).not.toContain(id)
    expect(await stored()).not.toContain('private')

    await app.tab('Connect')
    await expect(app.field('host.example.com')).toHaveValue('')
    await expect(app.running).toHaveCount(0)
    await expect(app.recent).toHaveCount(0)
  })

  test('says so when the sessions cannot be ended', async ({ app, server, network }) => {
    await app.login(server)
    await app.tab('Settings')
    network.goAway()
    await app.button('Erase local data').click()
    await expect
      .poll(() => app.questions.at(-1)?.message, { timeout: 15_000 })
      .toMatch(/could not be reached.*up to 2 hours/)
  })
})
