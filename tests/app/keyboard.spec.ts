import type { Locator } from '@playwright/test'
import type { App } from '../support/app'
import { expect, test } from '../support/test'

const [WIDTH, HEIGHT] = [390, 844]

/**
 * Chrome on Android and Safari only make the "visual viewport" smaller when the
 * keyboard opens. A browser under test has no keyboard, so a stand-in reports it.
 */
async function reportViewport(app: App, height: number, offsetTop = 0, scale = 1) {
  const viewport = { height, offsetTop, scale }
  await app.page.evaluate((viewport) => {
    Object.assign(window.visualViewport!, viewport)
    for (const type of ['resize', 'scroll']) window.visualViewport!.dispatchEvent(new Event(type))
  }, viewport)
}

const bottom = async (what: Locator) => {
  const box = (await what.boundingBox())!
  return Math.round(box.y + box.height)
}

/** All of it is between the top of the page and `end`. */
async function expectAbove(what: Locator, end: number) {
  await expect.poll(() => bottom(what)).toBeLessThanOrEqual(end + 1)
  expect((await what.boundingBox())!.y).toBeGreaterThanOrEqual(-1)
}

test.beforeEach(async ({ app }) => {
  await app.page.addInitScript((height) => {
    const standIn = Object.assign(new EventTarget(), { height, offsetTop: 0, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { value: standIn })
  }, HEIGHT)
  await app.page.reload()
})

test('the terminal makes room for the keyboard', async ({ app, server }) => {
  await app.login(server)
  const keys = app.keyBar.last()
  const rows = async () => Number((await app.run('stty size'))[0]!.split(' ')[0])
  const normal = await rows()
  await reportViewport(app, 500)
  await expect.poll(() => bottom(keys)).toBeLessThanOrEqual(500)
  expect(await bottom(keys), 'right above the keyboard').toBeGreaterThan(485)
  await expect.poll(rows).toBeLessThan(normal)
  expect((await app.run('seq 1 100')).at(-1)).toBe('100')
  await expect(app.button('Files')).toBeVisible()

  // Browsers may also move the page up.
  const before = await bottom(keys)
  await reportViewport(app, 500, 120)
  await expect.poll(() => bottom(keys)).toBe(before + 120)

  await reportViewport(app, HEIGHT)
  await expect.poll(rows).toBe(normal)
})

test('zooming in is not mistaken for a keyboard', async ({ app, server }) => {
  await app.login(server)
  const size = await app.run('stty size')
  await reportViewport(app, HEIGHT / 2, 100, 2)
  await app.page.waitForTimeout(400)
  expect(await app.run('stty size')).toEqual(size)
})

test('a form keeps the field in sight that someone types in', async ({ app, server }) => {
  await app.newServerButton.click()
  for (const label of [/^Name/, 'Password', 'Address or ssh command']) {
    await app.field(label).click()
    await reportViewport(app, 420)
    await expectAbove(app.field(label), 420)
    await reportViewport(app, HEIGHT)
  }
  await app.login(server)
  await app.disconnect()

  await app.servers.getByRole('button').first().click()
  await app.field('Password').click()
  await reportViewport(app, 420)
  await expectAbove(app.field('Password'), 420)
  await expectAbove(app.connectButton, 420)
})

test('the editor keeps the line in sight that someone types in', async ({
  app,
  folder,
  server,
}) => {
  const line = app.page.locator('.cm-activeLine')
  await app.login(server)
  folder.sh('seq 1 200 > long.txt')
  await app.edit(folder, 'long.txt')
  await app.page.mouse.click(200, 700)
  await reportViewport(app, 480)
  await expect.poll(() => bottom(app.page.locator('.cm-scroller'))).toBeLessThanOrEqual(480)
  await expectAbove(line, 480)

  // On its side, a phone has little room for a keyboard and nothing to spare for the rest.
  await reportViewport(app, HEIGHT)
  await app.page.setViewportSize({ width: HEIGHT, height: WIDTH })
  await reportViewport(app, WIDTH)
  await app.page.mouse.click(300, 250)
  await reportViewport(app, 190)
  await expectAbove(line, 190)
  await app.page.keyboard.type('typed ')
  await expect(line).toContainText('typed')
  await expectAbove(line, 190)
  expect((await app.page.locator('.cm-scroller').boundingBox())!.height).toBeGreaterThan(80)
  await app.key('Save').click()
  await expect.poll(() => folder.read('long.txt')).toContain('typed')
})

test('a terminal on its side still shows some lines above the keyboard', async ({
  app,
  server,
}) => {
  await app.login(server)
  await app.page.setViewportSize({ width: HEIGHT, height: WIDTH })
  await reportViewport(app, WIDTH)
  await app.type('')
  await reportViewport(app, 190)
  const size = async () => (await app.run('stty size'))[0]!.split(' ').map(Number)
  await expect.poll(async () => (await size())[0]).toBeLessThan(12)
  const [rows, columns] = await size()
  expect(rows).toBeGreaterThanOrEqual(4)
  expect(columns).toBeGreaterThan(80)
  await expectAbove(app.keyBar.last(), 190)
})

test('the page does not ask Android to resize it as well', async ({ app }) => {
  await expect(app.page.locator('meta[name=viewport]')).not.toHaveAttribute(
    'content',
    /interactive-widget/,
  )
})
