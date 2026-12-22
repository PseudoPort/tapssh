import { readFileSync } from 'node:fs'
import type { App } from '../support/app'
import { endSession } from '../support/session'
import { expect, test } from '../support/test'

/** Closes the open file without saving it. */
async function close(app: App) {
  await app.closeButton.click()
  await expect(app.editor).toBeHidden()
}

test.describe('saving changes nothing but what was typed', () => {
  for (const [what, contents, typed, saved] of [
    ['Windows line endings', 'one\r\ntwo\r\n', 'three\nfour', 'one\r\ntwo\r\nthree\r\nfour'],
    ['mixed line endings', 'a\r\nb\nc\rd\n', 'X', 'a\r\nb\nc\rd\nX'],
    ['a byte order mark', '\ufeffone\n', 'X', '\ufeffone\nX'],
    ['other scripts and emoji', 'é € 中 😀\n', 'ü→', 'é € 中 😀\nü→'],
    ['no line break at the end', 'one\ntwo', 'X', 'one\ntwoX'],
    ['an empty file', '', 'first', 'first'],
  ] as const) {
    test(what, async ({ app, server, folder }) => {
      folder.write('file.txt', contents)
      await app.login(server)
      await app.edit(folder, 'file.txt')
      await app.append(typed)
      await app.save()
      expect(folder.read('file.txt')).toBe(saved)
    })
  }

  test('a name with spaces and quotes', async ({ app, server, folder }) => {
    const name = `sp ace'"#?.txt`
    folder.write(name, 'one\n')
    await app.login(server)
    await app.edit(folder, name)
    await app.append('two')
    await app.save()
    expect(folder.read(name)).toBe('one\ntwo')
  })
})

test('a file in an old encoding can be read but not changed', async ({ app, server, folder }) => {
  const contents = Buffer.from('café crème\n', 'latin1')
  folder.write('file.txt', contents)
  await app.login(server)
  await app.edit(folder, 'file.txt')
  expect(await app.editorText()).toBe('café crème\n')
  await expect(app.page.getByText(/^Read-only:/)).toBeVisible()

  await app.append('X')
  await app.page.keyboard.press('Control+s')
  expect(await app.editorText()).toBe('café crème\n')
  await expect(app.saveButton).toHaveCount(0)
  await close(app)
  expect(app.questions).toEqual([])
  expect(folder.bytes('file.txt').equals(contents)).toBe(true)
})

test('a file with a zero byte far into it is called binary', async ({ app, server, folder }) => {
  folder.write('file.txt', 'text\n'.repeat(3000) + '\0')
  await app.login(server)
  await app.browse(folder.path)
  await app.openEntry('file.txt')
  await expect(app.page.getByText(/^Binary file/)).toBeVisible()
})

test.describe('with unsaved changes', () => {
  test.beforeEach(async ({ app, server, folder }) => {
    folder.sh('echo original > file.txt')
    await app.login(server)
    await app.edit(folder, 'file.txt')
  })

  test('closing asks first', async ({ app }) => {
    await app.append('mine')
    app.answer = false
    await app.closeButton.click()
    expect(app.questions).toEqual([
      { type: 'confirm', message: expect.stringContaining('Discard') },
    ])
    expect(await app.editorText()).toBe('original\nmine')
    app.answer = true
    await close(app)
  })

  test('closing asks nothing after typing something and taking it back', async ({ app }) => {
    await app.append('X')
    await expect(app.saveButton).toBeVisible()
    await app.page.keyboard.press('Backspace')
    await expect(app.savedButton).toBeVisible()
    await close(app)
    expect(app.questions).toEqual([])
  })

  test('other screens can be looked at', async ({ app }) => {
    await app.append('mine')
    for (const name of ['Terminal', 'Settings', 'Connect', 'Files'] as const) await app.tab(name)
    expect(await app.editorText()).toBe('original\nmine')
    await expect(app.saveButton).toBeEnabled()
  })

  test('a refresh warns, and keeps them', async ({ app, folder }) => {
    await app.append('mine')
    await app.page.reload()
    expect(app.questions).toEqual([{ type: 'beforeunload', message: '' }])

    await app.prompt()
    await app.tab('Files')
    await expect(app.page.getByText('Not saved yet:')).toBeVisible()
    await app.button(folder.at('file.txt')).click()
    await expect(app.editor).toBeVisible()
    expect(await app.editorText()).toBe('original\nmine')
    await app.save()
    expect(folder.read('file.txt')).toBe('original\nmine')
    await close(app)
    await expect(app.page.getByText('Not saved yet:')).toBeHidden()
  })

  test('closing the browser tab warns, also when they are from before a refresh', async ({
    app,
  }) => {
    await app.append('mine')
    await app.page.reload()
    await app.prompt()
    await app.tab('Files')
    await expect(app.page.getByText('Not saved yet:')).toBeVisible()
    // Browsers only ask on a page that someone has used.
    await app.page.mouse.click(200, 500)
    app.questions.length = 0
    await app.page.close({ runBeforeUnload: true })
    await expect.poll(() => app.questions).toEqual([{ type: 'beforeunload', message: '' }])
  })

  test('Disconnect names the file', async ({ app }) => {
    await app.append('mine')
    await app.tab('Terminal')
    app.answer = false
    await app.disconnectButton.click()
    expect(app.questions).toEqual([
      { type: 'confirm', message: expect.stringContaining('unsaved changes to file.txt') },
    ])
    await expect(app.disconnectButton).toBeVisible()

    app.answer = true
    app.questions.length = 0
    await app.disconnectButton.click()
    await expect(app.page.getByRole('heading', { name: 'Quick connect' })).toBeVisible()
    await app.page.reload()
    expect(app.questions, 'nothing is left to warn about').toHaveLength(1)
  })

  test('the end of the session loses nothing', async ({ app, server, folder }) => {
    await app.append('mine')
    await endSession(await app.sessionId())
    await expect(app.page.getByText(/^Not saved, and the session has ended/)).toBeVisible()
    await expect(app.saveButton).toBeDisabled()
    expect(await app.editorText()).toBe('original\nmine')

    await app.tab('Connect')
    await app.login(server)
    await app.tab('Files')
    await app.button(folder.at('file.txt')).click()
    await expect(app.editor).toBeVisible()
    await app.save()
    expect(folder.read('file.txt')).toBe('original\nmine')
  })
})

test.describe('a file that changed on the server', () => {
  test.beforeEach(async ({ app, server, folder }) => {
    folder.sh('echo original > file.txt')
    await app.login(server)
    await app.edit(folder, 'file.txt')
    await app.append('mine')
  })

  test('is only replaced after a yes', async ({ app, folder }) => {
    folder.sh('echo someone else was here > file.txt')
    app.answer = false
    await app.saveButton.click()
    await expect(app.page.getByText(/^Not saved\./)).toBeVisible()
    expect(app.questions).toEqual([
      { type: 'confirm', message: expect.stringContaining('changed on the server') },
    ])
    expect(folder.read('file.txt')).toBe('someone else was here\n')

    app.answer = true
    await app.save()
    expect(folder.read('file.txt')).toBe('original\nmine')
  })

  test('is only created again after a yes', async ({ app, folder }) => {
    folder.sh('rm file.txt')
    await app.save()
    expect(app.questions).toEqual([
      { type: 'confirm', message: expect.stringContaining('is gone') },
    ])
    expect(folder.read('file.txt')).toBe('original\nmine')
  })
})

test.describe('while it saves', () => {
  test.beforeEach(async ({ app, server, folder, network }) => {
    folder.sh('echo original > file.txt')
    await app.login(server)
    await app.edit(folder, 'file.txt')
    await app.append('one')
    network.latency = 400
    await app.page.keyboard.press('Control+s')
  })

  test('typing goes on, and that part stays unsaved', async ({ app, folder, network }) => {
    await app.page.keyboard.type(' two')
    await expect.poll(() => folder.read('file.txt')).toBe('original\none')
    await expect(app.saveButton).toBeEnabled()
    network.latency = 0
    await app.save()
    expect(folder.read('file.txt')).toBe('original\none two')
    expect(app.questions).toEqual([])
  })

  test('taking a change back makes the older text unsaved', async ({ app, folder, network }) => {
    await app.page.keyboard.press('Control+z')
    await expect.poll(() => folder.read('file.txt')).toBe('original\none')
    await expect(app.saveButton).toBeEnabled()
    expect(await app.editorText()).toBe('original\n')
    network.latency = 0
    await app.save()
    expect(folder.read('file.txt')).toBe('original\n')
    expect(app.questions).toEqual([])
  })

  test('saving again is harmless', async ({ app, folder }) => {
    await app.page.keyboard.press('Control+s')
    await app.page.keyboard.press('Control+s')
    await expect(app.savedButton).toBeVisible()
    expect(folder.read('file.txt')).toBe('original\none')
    expect(app.questions).toEqual([])
  })

  test('closing asks nothing, and opening the file again waits for it', async ({ app, folder }) => {
    await close(app)
    await app.openEntry('file.txt')
    await expect(app.editor).toBeVisible()
    expect(await app.editorText()).toBe('original\none')
    expect(folder.read('file.txt')).toBe('original\none')
    await expect(app.savedButton).toBeVisible()
    expect(app.questions).toEqual([])
  })

  test('closing asks about what was typed since', async ({ app, folder }) => {
    await app.page.keyboard.type(' two')
    app.answer = false
    await app.closeButton.click()
    expect(app.questions).toEqual([
      { type: 'confirm', message: expect.stringContaining('Discard') },
    ])
    app.answer = true
    await close(app)
    await expect.poll(() => folder.read('file.txt')).toBe('original\none')
    await expect(app.page.getByText('Not saved yet:')).toBeHidden()
  })

  for (const [what, typed] of [
    ['closing', ''],
    ['closing and discarding what was typed since', ' two'],
  ] as const) {
    test(`${what}, and losing the connection, offers the text again`, async ({
      app,
      folder,
      network,
    }) => {
      network.freeze()
      await app.page.keyboard.type(typed)
      await close(app)
      expect(app.questions).toHaveLength(typed ? 1 : 0)
      network.goAway()
      network.latency = 0
      await expect(app.page.getByText('Not saved yet:')).toBeVisible({ timeout: 15_000 })
      network.comeBack()
      await app.button(folder.at('file.txt')).click()
      await expect(app.editor).toBeVisible()
      await app.save()
      expect(folder.read('file.txt')).toBe('original\none')
    })
  }
})

test.describe('on a bad connection', () => {
  test.beforeEach(async ({ app, server, folder }) => {
    folder.sh('echo original > file.txt')
    await app.login(server)
    await app.edit(folder, 'file.txt')
    await app.append('mine')
  })

  test('saving works right after a short drop', async ({ app, folder, network }) => {
    network.cut()
    await app.save()
    expect(folder.read('file.txt')).toBe('original\nmine')
  })

  test('a save that fails says why, and offers the text in other ways', async ({
    app,
    folder,
    network,
  }) => {
    network.goAway()
    await app.saveButton.click()
    await expect(app.page.getByText(/^Not saved\..*connection dropped/is)).toBeVisible()

    await app.button('Copy text').click()
    await expect(app.button('Copied')).toBeVisible()
    expect(await app.page.evaluate(() => navigator.clipboard.readText())).toBe('original\nmine')

    const download = app.page.waitForEvent('download')
    await app.button('Download').click()
    expect((await download).suggestedFilename()).toBe('file.txt')
    expect(readFileSync(await (await download).path(), 'utf8')).toBe('original\nmine')

    network.comeBack()
    await app.save()
    expect(folder.read('file.txt')).toBe('original\nmine')
  })

  test('a save whose answer got lost is not taken for a change by someone else', async ({
    app,
    folder,
    network,
  }) => {
    network.latency = 500
    await app.saveButton.click()
    await expect.poll(() => folder.read('file.txt'), { intervals: [10] }).toBe('original\nmine')
    network.cut()
    await expect(app.page.getByText(/^Not saved\./)).toBeVisible()
    network.latency = 0
    await app.append(' and more')
    await app.save()
    expect(folder.read('file.txt')).toBe('original\nmine and more')
    expect(app.questions).toEqual([])
  })

  test('a save after waking up does not wait for a dead connection', async ({
    app,
    folder,
    network,
  }) => {
    network.freeze()
    await app.lookAgain()
    await app.page.waitForTimeout(4000)
    await app.saveButton.click()
    await expect(app.savedButton).toBeVisible({ timeout: 4000 })
    expect(folder.read('file.txt')).toBe('original\nmine')
  })
})
