// A deploy replaces the scripts of the app. A page from before it can't load the
// ones that it hasn't used yet.

import type { App } from '../support/app'
import { expect, test } from '../support/test'

/** Makes scripts unavailable, until the function that it returns is called. */
async function withhold(app: App, scripts: RegExp, how: 'missing' | 'unreachable' = 'missing') {
  let available = false
  await app.page.route(scripts, (route) => {
    if (available) return route.continue()
    if (how === 'unreachable') return route.abort()
    return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' })
  })
  return () => {
    available = true
  }
}

test('the page reloads once when the terminal is missing', async ({ app, server }) => {
  const deployed = await withhold(app, /assets\/xterm-.*\.js/)
  const { loads } = app
  await app.startLogin({ port: server.port })
  await expect(app.page.getByText(/^The terminal failed to load/)).toBeVisible()
  await app.page.waitForTimeout(1500)
  expect(app.loads, 'once, not over and over').toBe(loads + 1)

  deployed()
  await app.button('Reload').click()
  await app.trustButton.click()
  await app.prompt()
})

test('a terminal that cannot be loaded says so', async ({ app, server }) => {
  const reachable = await withhold(app, /assets\/(xterm|addon-fit)/, 'unreachable')
  const { loads } = app
  await app.startLogin({ port: server.port })
  await expect(app.page.getByText(/^The terminal failed to load/)).toBeVisible()
  await expect(app.button('Reload')).toBeVisible()
  expect(app.loads).toBeLessThanOrEqual(loads + 1)
  reachable()
  await app.button('Reload').click()
  await app.trustButton.click()
  await app.prompt()
})

test('the page reloads when the editor is missing, and keeps unsaved changes', async ({
  app,
  server,
  folder,
}) => {
  folder.sh('echo original > file.txt')
  await app.login(server)
  await app.edit(folder, 'file.txt')
  await app.append('mine')
  // From here on, the change is only a draft that the page offers to open.
  await app.page.reload()
  await app.prompt()

  const deployed = await withhold(app, /assets\/Editor-/)
  const { loads } = app
  app.questions.length = 0
  await app.tab('Files')
  await app.button(folder.at('file.txt')).click()
  await expect.poll(() => app.loads).toBe(loads + 1)
  deployed()
  expect(app.questions, 'it asks nothing, because nothing gets lost').toEqual([])

  await app.prompt()
  await app.tab('Files')
  await app.button(folder.at('file.txt')).click()
  await expect(app.editor).toBeVisible()
  expect(await app.editorText()).toBe('original\nmine')
})
