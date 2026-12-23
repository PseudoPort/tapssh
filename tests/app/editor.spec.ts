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
  await expect(app.page.getByText(/You can only read it\.$/)).toBeVisible()

  await app.append('X')
  await app.page.keyboard.press('Control+s')
  expect(await app.editorText()).toBe('café crème\n')
  await expect(app.saveButton).toHaveCount(0)
  await close(app)
  expect(folder.bytes('file.txt').equals(contents)).toBe(true)
})

test('a file with a zero byte far into it is called binary', async ({ app, server, folder }) => {
  folder.write('file.txt', 'text\n'.repeat(3000) + '\0')
  await app.login(server)
  await app.browse(folder.path)
  await app.openEntry('file.txt')
  await expect(app.page.getByText(/^This is no text/)).toBeVisible()
})

test.describe('with unsaved changes', () => {
  test.beforeEach(async ({ app, server, folder }) => {
    folder.sh('echo original > file.txt')
    await app.login(server)
    await app.edit(folder, 'file.txt')
  })

  test('closing asks what to do with them', async ({ app, folder }) => {
    await app.append('mine')
    await app.closeButton.click()
    await app.answer('Save your changes?', 'Keep editing')
    expect(await app.editorText()).toBe('original\nmine')

    await app.closeButton.click()
    await app.answer('Save your changes?', 'Discard')
    await expect(app.editor).toBeHidden()
    await expect(app.unsaved).toBeHidden()
    expect(folder.read('file.txt')).toBe('original\n')

    await app.openEntry('file.txt')
    await app.append('second try')
    await app.closeButton.click()
    await app.answer('Save your changes?', 'Save and close')
    await expect(app.editor).toBeHidden()
    expect(folder.read('file.txt')).toBe('original\nsecond try')
  })

  test('closing asks nothing after typing something and taking it back', async ({ app }) => {
    await app.append('X')
    await expect(app.saveButton).toBeEnabled()
    await app.page.keyboard.press('Backspace')
    await expect(app.saveButton).toBeDisabled()
    await close(app)
  })

  test('everything else can be looked at', async ({ app }) => {
    await app.append('mine')
    await app.tab('Terminal')
    await app.openSettings('Trusted servers')
    await app.closePage()
    await app.closePage()
    await app.continue('tester@testbox')
    await app.tab('Files')
    expect(await app.editorText()).toBe('original\nmine')
    await expect(app.saveButton).toBeEnabled()
  })

  test('a refresh warns, and keeps them', async ({ app, folder }) => {
    await app.append('mine')
    await app.page.reload()
    expect(app.warnings).toBe(1)

    await app.prompt()
    await app.tab('Files')
    await app.openUnsaved('file.txt')
    expect(await app.editorText()).toBe('original\nmine')
    await app.save()
    expect(folder.read('file.txt')).toBe('original\nmine')
    await close(app)
    await expect(app.unsaved).toBeHidden()
  })

  test('closing the browser tab warns, also when they are from before a refresh', async ({
    app,
  }) => {
    await app.append('mine')
    await app.page.reload()
    await app.prompt()
    await app.tab('Files')
    await expect(app.unsaved).toBeVisible()
    // Browsers only ask on a page that someone has used.
    await app.page.mouse.click(200, 700)
    await app.page.close({ runBeforeUnload: true })
    await expect.poll(() => app.warnings).toBe(2)
  })

  test('Disconnect names the file', async ({ app }) => {
    await app.append('mine')
    await app.pressDisconnect()
    const question = app.question(/^End the session on/)
    await expect(question).toContainText('file.txt')
    await app.answer(/^End the session on/, 'Cancel')
    expect(await app.editorText()).toBe('original\nmine')

    await app.disconnect()
    await expect(app.servers).toHaveCount(1)
    await app.page.reload()
    expect(app.warnings, 'nothing is left to warn about').toBe(1)
  })

  test('the end of the session loses nothing', async ({ app, folder }) => {
    await app.append('mine')
    await endSession(await app.sessionId())
    await expect(app.page.getByText(/^Not saved, and the session has ended/)).toBeVisible()
    await expect(app.saveButton).toBeDisabled()
    expect(await app.editorText()).toBe('original\nmine')
    await app.closeButton.click()
    await app.answer('Keep your changes?', 'Keep them for later')

    await app.home()
    await app.loginAgain('tester@testbox')
    await app.tab('Files')
    await app.openUnsaved('file.txt')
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
    await app.saveButton.click()
    await app.answer('file.txt changed on the server', 'Leave it')
    await expect(app.page.getByText(/^Not saved\./)).toBeVisible()
    expect(folder.read('file.txt')).toBe('someone else was here\n')

    await app.saveButton.click()
    await app.answer('file.txt changed on the server', 'Replace it with mine')
    await expect(app.saved).toBeVisible()
    expect(folder.read('file.txt')).toBe('original\nmine')
  })

  test('is only created again after a yes', async ({ app, folder }) => {
    folder.sh('rm file.txt')
    await app.saveButton.click()
    await app.answer('file.txt is gone from the server', 'Save it again')
    await expect(app.saved).toBeVisible()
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
  })

  test('taking a change back makes the older text unsaved', async ({ app, folder, network }) => {
    await app.page.keyboard.press('Control+z')
    await expect.poll(() => folder.read('file.txt')).toBe('original\none')
    await expect(app.saveButton).toBeEnabled()
    expect(await app.editorText()).toBe('original\n')
    network.latency = 0
    await app.save()
    expect(folder.read('file.txt')).toBe('original\n')
  })

  test('saving again is harmless', async ({ app, folder }) => {
    await app.page.keyboard.press('Control+s')
    await app.page.keyboard.press('Control+s')
    await expect(app.saved).toBeVisible()
    await app.asksNothing()
    expect(folder.read('file.txt')).toBe('original\none')
  })

  test('closing asks nothing, and opening the file again waits for it', async ({ app, folder }) => {
    await close(app)
    await app.openEntry('file.txt')
    await expect(app.editor).toBeVisible()
    expect(await app.editorText()).toBe('original\none')
    expect(folder.read('file.txt')).toBe('original\none')
    await expect(app.saveButton).toBeDisabled()
  })

  test('closing asks about what was typed since', async ({ app, folder }) => {
    await app.page.keyboard.type(' two')
    await app.closeButton.click()
    await app.answer('Save your changes?', 'Discard')
    await expect(app.editor).toBeHidden()
    await expect.poll(() => folder.read('file.txt')).toBe('original\none')
    await expect(app.unsaved).toBeHidden()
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
      await app.closeButton.click()
      if (typed) await app.answer('Save your changes?', 'Discard')
      await expect(app.editor).toBeHidden()
      network.goAway()
      network.latency = 0
      await expect(app.unsaved).toBeVisible({ timeout: 15_000 })
      network.comeBack()
      await app.openUnsaved('file.txt')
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
    await expect(app.page.getByText('Copied')).toBeVisible()
    expect(await app.copied()).toBe('original\nmine')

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
    await expect(app.saved).toBeVisible({ timeout: 4000 })
    expect(folder.read('file.txt')).toBe('original\nmine')
  })
})

test('the keys below the text do what they say', async ({ app, server, folder }) => {
  folder.sh('echo one > file.php')
  await app.login(server)
  await app.edit(folder, 'file.php')
  await app.append('two')
  await app.key('{').tap()
  await app.key('}').tap()
  expect(await app.editorText()).toBe('one\ntwo{}')
  await expect(app.editor, 'the keyboard stays open').toBeFocused()
  await app.key('Undo').tap()
  expect(await app.editorText()).not.toBe('one\ntwo{}')
  await app.key('Redo').tap()
  expect(await app.editorText()).toBe('one\ntwo{}')
  await app.key('Tab').tap()
  expect(await app.editorText()).toBe('one\n  two{}')

  await app.key('Find').tap()
  const search = app.page.locator('.cm-search input[name=search]')
  await expect(search).toBeFocused()
  await search.pressSequentially('one')
  await expect(app.page.locator('.cm-searchMatch')).toHaveCount(1)
  await app.key('Find').tap()
  await expect(search).toBeHidden()
})
