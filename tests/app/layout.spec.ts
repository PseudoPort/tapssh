import type { Locator } from '@playwright/test'
import type { App } from '../support/app'
import { expect, test } from '../support/test'

const NAME = 'tester@testbox'

test.describe('the back gesture', () => {
  /** How far back someone can go before they leave the app. */
  const steps = (app: App) => app.page.evaluate(() => history.state?.layers ?? 0)

  /** Goes back once the app has counted its steps, which is long before a person would. */
  async function back(app: App, from: number): Promise<void> {
    await expect.poll(() => steps(app)).toBe(from)
    await app.page.goBack()
  }

  test('closes what is on top, one thing at a time', async ({ app, server, folder }) => {
    const { page } = app
    folder.write('file', 'text')
    await app.login(server)

    await app.openSessionMenu()
    await back(app, 2)
    await expect(app.dialog).toHaveCount(0)
    await expect(app.button('Back to servers')).toBeVisible()

    await app.edit(folder, 'file')
    await app.button('Back to servers').click()
    await expect(app.running).toHaveCount(1)
    await expect.poll(() => steps(app), 'a file behind the list is none of its steps').toBe(0)
    await app.continue(NAME)
    await app.tab('Files')
    await back(app, 2)
    await expect(app.editor).toBeHidden()
    await expect(app.entry('file')).toBeVisible()
    await back(app, 1)
    await expect(app.running).toHaveCount(1)

    await app.openSettings('Key bar')
    await expect(page.getByRole('dialog', { name: 'Key bar' })).toBeVisible()
    await back(app, 2)
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
    await back(app, 1)
    await expect(app.dialog).toHaveCount(0)
    await expect.poll(() => steps(app)).toBe(0)
    expect(app.loads).toBe(1)
    await app.continue(NAME)
    expect(await app.run('echo still here')).toEqual(['still here'])
  })

  test('asks about unsaved changes, and can be turned down', async ({ app, server, folder }) => {
    folder.write('file', 'text')
    await app.login(server)
    await app.edit(folder, 'file')
    await app.append(' and more')
    for (let i = 0; i < 2; i++) {
      await back(app, 2)
      await app.answer('Save your changes?', 'Keep editing')
      await expect(app.editor).toBeVisible()
    }
    await back(app, 2)
    await expect(app.question('Save your changes?')).toBeVisible()
    await back(app, 3)
    await expect(app.question('Save your changes?'), 'which is an answer too').toBeHidden()
    await expect(app.editor).toHaveText('text and more')

    await back(app, 2)
    await app.answer('Save your changes?', 'Save and close')
    await expect(app.editor).toBeHidden()
    await expect.poll(() => folder.read('file')).toBe('text and more')
  })

  test('still fits after a refresh', async ({ app, server }) => {
    await app.login(server)
    await app.openSessionMenu()
    await expect.poll(() => steps(app)).toBe(2)
    await app.page.reload()
    await app.prompt()
    await back(app, 1) // The menu is gone.
    await expect(app.running).toHaveCount(1)
    expect(app.loads).toBe(2)
  })
})

test('turning the phone loses nothing', async ({ app, server, folder }) => {
  const { page } = app
  const turn = async (how: 'on its side' | 'upright') => {
    await page.setViewportSize(
      how === 'upright' ? { width: 390, height: 844 } : { width: 844, height: 390 },
    )
    await expect(page.getByRole('navigation', { name: 'Workspace' })).toHaveCount(
      how === 'upright' ? 0 : 1,
    )
  }
  await app.newServerButton.click()
  await app.fillForm({ host: 'testbox', password: 'typed before' })
  await page.setViewportSize({ width: 844, height: 390 })
  await expect(app.field('Password')).toHaveValue('typed before')
  await app.login(server)
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible()
  await app.run('echo from the side')

  await turn('upright')
  await expect.poll(() => app.lines()).toContain('from the side')
  folder.write('file', 'text')
  await app.edit(folder, 'file')
  await app.append(' and more')
  await turn('on its side')
  await expect(app.editor).toHaveText('text and more')
  await page.keyboard.press('Control+z')
  await expect(app.editor, 'nor what can be undone').toHaveText('text')
  await app.tab('Terminal')
  await expect.poll(() => app.lines()).toContain('from the side')
  expect(app.timesResumed(), 'over the same connection').toBe(0)
})

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false })

  const tabOf = (app: App, name: string) => app.page.getByRole('tab', { name })
  const show = (app: App, pane: string) =>
    app.page.getByRole('group', { name: 'Panes' }).getByRole('button', { name: pane, exact: true })

  test('files open in tabs, each with its own changes', async ({ app, server, folder }) => {
    folder.write('one', '1')
    folder.write('two', '2')
    await app.login(server)
    await app.edit(folder, 'one')
    await app.append(' changed')
    await app.openEntry('two')
    await expect(app.editor).toHaveText('2')
    await expect(tabOf(app, 'one').getByTitle('Not saved yet')).toBeVisible()
    await expect(tabOf(app, 'two').getByTitle('Not saved yet')).toHaveCount(0)

    // From the list, a file that is open already only comes to the front.
    await app.openEntry('one')
    await expect(app.editor).toHaveText('1 changed')
    await expect(app.page.getByRole('tab')).toHaveCount(2)
    await tabOf(app, 'two').click()
    await expect(app.editor).toHaveText('2')

    await app.button('Close one').click()
    await app.answer('Save your changes?', 'Save and close')
    await expect(app.page.getByRole('tab')).toHaveCount(1)
    expect(folder.read('one')).toBe('1 changed')
    await expect(app.editor).toHaveText('2')
    await app.button('Close two').click()
    await expect(app.editor).toHaveCount(0)
  })

  test('each part can be hidden, resized and is remembered', async ({ app, server, folder }) => {
    const { page } = app
    const files = page.getByRole('separator', { name: 'Width of the files' })
    const terminal = page.getByRole('separator', { name: 'Height of the terminal' })
    const drag = async (splitter: Locator, x: number, y: number) => {
      const box = (await splitter.boundingBox())!
      const [fromX, fromY] = [box.x + box.width / 2, box.y + box.height / 2]
      await page.mouse.move(fromX, fromY)
      await page.mouse.down()
      await page.mouse.move(fromX + x, fromY + y, { steps: 4 })
      await page.mouse.up()
    }
    const columns = async () => Number((await app.run('stty size'))[0]!.split(' ')[1])
    folder.write('file', 'text')
    await app.login(server)
    await app.edit(folder, 'file')

    const before = await columns()
    await drag(files, 120, 0)
    await expect(files).toHaveAttribute('aria-valuenow', '436')
    await expect.poll(columns).toBeLessThan(before - 10)
    const height = Number(await terminal.getAttribute('aria-valuenow'))
    await terminal.focus()
    await page.keyboard.press('ArrowUp')
    await expect(terminal).toHaveAttribute('aria-valuenow', String(height + 4))

    await show(app, 'Files').click()
    await expect(app.entry('file')).toBeHidden()
    await expect.poll(columns).toBeGreaterThan(before + 30)
    await show(app, 'Terminal').click()
    await expect(page.locator('.xterm')).toBeHidden()
    await expect(app.editor).toBeVisible()

    await page.reload()
    await expect(show(app, 'Files')).toHaveAttribute('aria-pressed', 'false')
    await expect(show(app, 'Terminal')).toHaveAttribute('aria-pressed', 'false')
    await show(app, 'Files').click()
    await show(app, 'Terminal').click()
    await expect(files).toHaveAttribute('aria-valuenow', '436')
    expect(await app.run('echo still here')).toEqual(['still here'])
  })

  test('a path that goes to the terminal brings it back', async ({ app, server, folder }) => {
    folder.write('file', 'text')
    await app.login(server)
    await app.browse(folder.path)
    await show(app, 'Terminal').click()
    await expect(app.page.locator('.xterm')).toBeHidden()
    await app.action('file', 'Put path in the terminal')
    await expect(app.page.locator('.xterm')).toBeVisible()
    await expect.poll(async () => (await app.lines()).at(-1)).toMatch(/\/file$/)
  })

  test('files can be dropped on the folder, and nowhere else', async ({ app, server, folder }) => {
    const { page } = app
    const drop = async (target: Locator, name: string) => {
      const files = await page.evaluateHandle((name) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File(['dropped'], name))
        return transfer
      }, name)
      const accepted: boolean[] = []
      for (const type of ['dragenter', 'dragover', 'drop']) {
        accepted.push(
          await target.evaluate(
            (element, { type, files }) =>
              // Left alone, the browser would open the file in place of the app.
              !element.dispatchEvent(
                new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: files }),
              ),
            { type, files },
          ),
        )
      }
      return accepted.slice(1)
    }
    folder.write('here', 'x')
    await app.login(server)
    await app.browse(folder.path)
    expect(await drop(app.entry('here'), 'dropped')).toEqual([true, true])
    await expect(app.entry('dropped')).toBeVisible()
    expect(folder.read('dropped')).toBe('dropped')

    expect(await drop(page.locator('.xterm'), 'missed')).toEqual([true, true])
    await app.run('true')
    expect(folder.names().sort()).toEqual(['dropped', 'here'])
  })

  test('another session opens beside the list, with one click', async ({
    app,
    server,
    startServer,
  }) => {
    await app.login({ ...server, name: 'first' })
    await app.run('echo in the first')
    await app.login({ ...(await startServer({})), name: 'second' })
    await app.run('echo in the second')
    await expect(app.running).toHaveCount(2)
    await app.continue('first')
    await expect.poll(() => app.lines()).toContain('in the first')
    await app.continue('second')
    await expect.poll(() => app.lines()).toContain('in the second')
    await app.disconnect()
    await expect(app.running).toHaveCount(1)
    await expect(app.page.getByText('Choose a server on the left')).toBeVisible()
  })
})
