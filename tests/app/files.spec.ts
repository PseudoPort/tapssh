import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from '../support/test'

test.describe('opening', () => {
  test('a link shows what it points to', async ({ app, server, folder }) => {
    folder.sh(
      'echo old > file; mkdir folder; touch folder/inside; ln -s file to-file; ln -s folder to-folder; ln -s x to-nothing',
    )
    await app.login(server)
    await app.edit(folder, 'to-file')
    await app.append('new')
    await app.save()
    expect(folder.read('file')).toBe('old\nnew')
    expect(folder.sh('readlink to-file')).toBe('file')
    await app.closeButton.click()

    await app.openEntry('to-folder')
    await expect(app.entry('inside')).toBeVisible()
    await app.button('Up one level').click()
    await app.openEntry('to-nothing')
    await expect(app.page.getByText(/link to something that doesn't exist/)).toBeVisible()
  })

  test('goes on when the connection breaks meanwhile', async ({ app, server, folder, network }) => {
    folder.sh('mkdir folder; echo hello > folder/file')
    await app.login(server)
    await app.browse(folder.path)
    network.freeze()
    await app.openEntry('folder')
    network.cut()
    await expect(app.entry('file')).toBeVisible()
    network.freeze()
    await app.openEntry('file')
    network.cut()
    await expect(app.editor).toHaveText('hello')
  })

  test('something that is not a file says so', async ({ app, server, folder }) => {
    folder.sh('mkfifo pipe; ln -s pipe link')
    await app.login(server)
    await app.browse(folder.path)
    for (const name of ['pipe', 'link']) {
      await app.openEntry(name)
      await expect(app.page.getByText(/pipe, socket or device/)).toBeVisible()
      await app.closeButton.click()
    }
  })

  test('a file without permission says so', async ({ app, server, folder }) => {
    folder.sh('echo secret > file; chmod 000 file')
    await app.login(server)
    await app.browse(folder.path)
    await app.openEntry('file')
    await expect(app.page.getByText(/Permission denied/)).toBeVisible()
  })

  test('a file that is too big for the editor says how big it is', async ({
    app,
    server,
    folder,
  }) => {
    folder.sh('truncate --size 10G huge; head -c 300000 /dev/zero | tr "\\0" x > long')
    await app.login(server)
    await app.browse(folder.path)
    for (const [name, size] of [
      ['huge', /10\.00 GB/],
      ['long', /293\.0 KB/],
    ] as const) {
      await app.openEntry(name)
      await expect(app.page.getByText(/too big for inline preview/)).toHaveText(size)
      await app.closeButton.click()
    }
    await app.action('huge', 'Download')
    await expect(app.page.getByText(/Downloads are limited to/)).toBeVisible()
  })
})

test('files and folders can be made, renamed and deleted', async ({ app, server, folder }) => {
  folder.sh('echo one > one; echo two > two')
  await app.login(server)
  await app.browse(folder.path)
  app.answer = 'renamed'
  await app.action('one', 'Rename')
  await expect(app.entry('renamed')).toBeVisible()
  app.answer = 'two'
  await app.action('renamed', 'Rename')
  await expect(app.page.getByText(/already exists/)).toBeVisible()
  expect(folder.read('two')).toBe('two\n')

  app.answer = 'new'
  await app.page.getByRole('button', { name: /Folder/ }).click()
  await expect(app.entry('new')).toBeVisible()
  app.answer = true
  for (const name of ['new', 'renamed']) {
    await app.action(name, 'Delete')
    await expect(app.entry(name)).toBeHidden()
  }
  expect(folder.names()).toEqual(['two'])
})

test.describe('an upload with a name that is taken', () => {
  test.beforeEach(async ({ app, server, folder }) => {
    folder.sh('echo old > photo.jpg; echo old > README; mkdir notes.txt')
    await app.login(server)
    await app.browse(folder.path)
  })

  test('can be cancelled', async ({ app, folder }) => {
    await app.upload('photo.jpg', 'new')
    await expect(app.page.getByText('photo.jpg already exists')).toBeVisible()
    await app.button('Cancel').click()
    await expect(app.page.getByText('photo.jpg already exists')).toBeHidden()
    expect(folder.read('photo.jpg')).toBe('old\n')
    expect(folder.names()).toEqual(['README', 'notes.txt', 'photo.jpg'])
  })

  test('can be kept next to the other one', async ({ app, folder }) => {
    for (const [name, kept] of [
      ['photo.jpg', 'photo (1).jpg'],
      ['photo.jpg', 'photo (2).jpg'],
      ['README', 'README (1)'],
    ] as const) {
      await app.upload(name, kept)
      await app.button('Keep both').click()
      await expect(app.entry(kept)).toBeVisible()
      expect(folder.read(kept)).toBe(kept)
      expect(folder.read(name)).toBe('old\n')
    }
  })

  test('can replace the other one', async ({ app, folder }) => {
    await app.upload('photo.jpg', 'new')
    await app.button('Replace the file on the server').click()
    await expect.poll(() => folder.read('photo.jpg')).toBe('new')
    expect(folder.names()).toEqual(['README', 'notes.txt', 'photo.jpg'])
  })

  test('cannot replace a folder', async ({ app, folder }) => {
    await app.upload('notes.txt', 'new')
    await expect(app.page.getByText('There is already a folder named notes.txt')).toBeVisible()
    await expect(app.page.getByRole('button', { name: /Replace/ })).toHaveCount(0)
    await app.button('Keep both').click()
    await expect(app.entry('notes (1).txt')).toBeVisible()
    expect(folder.read('notes (1).txt')).toBe('new')
  })
})

test('an upload may have 8 MB, and not more', async ({ app, server, folder }) => {
  const contents = randomBytes(8 * 1024 * 1024)
  await app.login(server)
  await app.browse(folder.path)
  await app.upload('file', contents)
  await expect(app.entry('file')).toBeVisible({ timeout: 30_000 })
  expect(folder.bytes('file').equals(contents)).toBe(true)
  await app.upload('bigger', Buffer.alloc(contents.length + 1))
  await expect(app.page.getByText(/limited to 8/)).toBeVisible()
  expect(folder.names()).toEqual(['file'])
})

test.describe('on a slow connection', () => {
  const contents = randomBytes(4_500_000)

  test.beforeEach(async ({ app, server, folder }) => {
    await app.login(server)
    await app.browse(folder.path)
  })

  test('an upload may take as long as it needs, and shows how far it is', async ({
    app,
    folder,
    network,
  }) => {
    test.setTimeout(120_000)
    network.rate = 1_000_000
    const start = Date.now()
    await app.upload('file', contents)
    await expect(app.page.getByText('Uploading file')).toBeVisible()
    await expect(app.page.getByText(/[1-3]\d% of/)).toBeVisible({ timeout: 30_000 })
    await expect(app.page.getByText(/[6-9]\d% of/)).toBeVisible({ timeout: 60_000 })
    await expect(app.entry('file')).toBeVisible({ timeout: 60_000 })
    expect(Date.now() - start).toBeGreaterThan(30_000)
    expect(folder.bytes('file').equals(contents)).toBe(true)
  })

  test('a download may take as long as it needs', async ({ app, folder, network }) => {
    test.setTimeout(120_000)
    folder.write('file', contents)
    await app.page.getByRole('button', { name: /Refresh/ }).click()
    network.rate = 1_000_000
    const start = Date.now()
    const download = app.page.waitForEvent('download', { timeout: 90_000 })
    await app.action('file', 'Download')
    expect(readFileSync(await (await download).path()).equals(contents)).toBe(true)
    expect(Date.now() - start).toBeGreaterThan(30_000)
  })

  test('cancelling an upload leaves nothing behind', async ({ app, folder, network }) => {
    folder.sh('echo old > file')
    network.rate = 1_000_000
    await app.upload('file', contents)
    await app.button('Replace the file on the server').click()
    await expect(app.page.getByText(/[1-9]% of/)).toBeVisible()
    await app.button('cancel').click()
    await expect(app.button('cancel')).toBeHidden()
    network.rate = 0
    await expect.poll(() => folder.names()).toEqual(['file'])
    expect(folder.read('file')).toBe('old\n')
    // The connection still works, and nothing is reported as an error.
    await app.page.getByRole('button', { name: /Refresh/ }).click()
    await expect(app.entry('file')).toBeVisible()
    await expect(app.button('dismiss')).toHaveCount(0)
  })

  test('an upload that was cut off can be tried again', async ({ app, folder, network }) => {
    network.rate = 4_000_000
    await app.upload('file', contents)
    await expect(app.page.getByText(/[1-9]% of/)).toBeVisible()
    network.cut()
    network.rate = 0
    await app.button('try again').click()
    await expect(app.entry('file')).toBeVisible({ timeout: 20_000 })
    expect(folder.bytes('file').equals(contents)).toBe(true)
    await expect.poll(() => folder.names()).toEqual(['file'])
  })

  test('an upload goes on after the phone was asleep', async ({ app, folder, network }) => {
    test.setTimeout(120_000)
    network.rate = 1_500_000
    await app.upload('file', contents)
    await expect(app.page.getByText(/[1-9]% of/)).toBeVisible()
    network.freeze()
    await app.sleep(40_000)
    await app.lookAgain()
    // The network takes a moment longer to wake up.
    await app.page.waitForTimeout(4000)
    network.thaw()
    network.rate = 0
    await expect(app.entry('file')).toBeVisible({ timeout: 30_000 })
    expect(folder.bytes('file').equals(contents)).toBe(true)
    expect(folder.names()).toEqual(['file'])
  })

  test('opening another session drops an unfinished download', async ({
    app,
    folder,
    network,
    server,
  }) => {
    folder.write('file', contents)
    await app.page.getByRole('button', { name: /Refresh/ }).click()
    const first = await app.sessionId()
    const downloads: string[] = []
    app.page.on('download', (download) => downloads.push(download.suggestedFilename()))
    network.rate = 4_000_000
    await app.action('file', 'Download')
    await expect(app.page.getByText(/[1-9]% of/)).toBeVisible()

    await app.tab('Connect')
    await app.login(server)
    await expect.poll(() => app.openSockets().filter((url) => url.includes(first))).toEqual([])
    network.rate = 0
    await app.page.waitForTimeout(1500)
    expect(downloads).toEqual([])
  })
})

test('a folder with 3,000 files is not slower to work in', async ({ app, server, folder }) => {
  test.setTimeout(120_000)
  folder.sh(`
    mkdir few many
    seq -f "many/file%05g.txt" 1 3000 | xargs touch
    head -c 10000000 /dev/urandom | tee few/0.bin > many/0.bin
    echo hello | tee few/0.txt > many/0.txt
  `)
  await app.login(server)
  const devtools = await app.page.context().newCDPSession(app.page)

  /** How long typing and a download take there on a slow phone, in milliseconds. */
  const measure = async (name: string) => {
    await app.edit({ path: folder.at(name) }, '0.txt')
    await app.editor.click()
    await devtools.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    const typing: number[] = []
    for (let i = 0; i < 15; i++) {
      const start = Date.now()
      await app.page.keyboard.type('x')
      await app.page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => setTimeout(done))),
      )
      typing.push(Date.now() - start)
    }
    await app.closeButton.click()

    // Click from inside the page, because finding a row among 3,000 takes
    // Playwright longer than the download.
    const click = (selector: string, text: string) =>
      app.page.evaluate(
        ([selector, text]) =>
          [...document.querySelectorAll<HTMLElement>(selector!)]
            .find((e) => e.textContent!.includes(text!))!
            .click(),
        [selector, text],
      )
    await click('[aria-label="Actions for 0.bin"]', '')
    const download = app.page.waitForEvent('download', { timeout: 60_000 })
    const start = Date.now()
    await click('button', 'Download')
    await download
    await devtools.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    return { typing: typing.sort((a, b) => a - b)[7]!, download: Date.now() - start }
  }

  const few = await measure('few')
  await app.page.reload()
  await app.prompt()
  const many = await measure('many')
  expect(many.typing, `typing, compared to ${few.typing} ms`).toBeLessThan(few.typing * 2 + 50)
  expect(many.download, `downloading, compared to ${few.download} ms`).toBeLessThan(
    few.download * 2 + 1000,
  )
})
