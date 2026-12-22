import type { App } from '../support/app'
import { expect, test } from '../support/test'

const HEIGHT = 844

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

const bottom = async (app: App) => {
  const box = (await app.keyBar.boundingBox())!
  return Math.round(box.y + box.height)
}

test.beforeEach(async ({ app, server }) => {
  await app.page.addInitScript((height) => {
    const standIn = Object.assign(new EventTarget(), { height, offsetTop: 0, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { value: standIn })
  }, HEIGHT)
  await app.page.reload()
  await app.login(server)
})

test('the terminal makes room for the keyboard', async ({ app }) => {
  const tabs = app.page.locator('nav')
  const rows = async () => Number((await app.run('stty size'))[0]!.split(' ')[0])
  const normal = await rows()
  await reportViewport(app, 500)
  await expect(tabs).toBeHidden()
  await expect.poll(() => bottom(app)).toBe(500)
  await expect.poll(rows).toBeLessThan(normal)
  expect((await app.run('seq 1 100')).at(-1)).toBe('100')

  // Browsers may also move the page up.
  await reportViewport(app, 500, 120)
  await expect.poll(() => bottom(app)).toBe(620)

  await reportViewport(app, HEIGHT)
  await expect(tabs).toBeVisible()
  await expect.poll(rows).toBe(normal)
})

test('zooming in is not mistaken for a keyboard', async ({ app }) => {
  const size = await app.run('stty size')
  await reportViewport(app, HEIGHT / 2, 100, 2)
  await app.page.waitForTimeout(400)
  await expect(app.page.locator('nav')).toBeVisible()
  expect(await app.run('stty size')).toEqual(size)
})

test('the editor makes room for the keyboard', async ({ app, folder }) => {
  folder.sh('seq 1 200 > long.txt')
  await app.edit(folder, 'long.txt')
  await reportViewport(app, 480)
  await expect
    .poll(async () => {
      const box = (await app.page.locator('.cm-scroller').boundingBox())!
      return box.y + box.height
    })
    .toBeLessThanOrEqual(481)
})

test('the page does not ask Android to resize it as well', async ({ app }) => {
  await expect(app.page.locator('meta[name=viewport]')).not.toHaveAttribute(
    'content',
    /interactive-widget/,
  )
})
