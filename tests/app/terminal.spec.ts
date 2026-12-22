import type { Page } from '@playwright/test'
import type { App } from '../support/app'
import { expect, test } from '../support/test'

const desktop = { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false }

/** Starts a program that takes over the terminal, and waits until it shows something. */
async function start(app: App, command: string, shows: string | RegExp) {
  await app.type(`clear; ${command}\n`)
  await expect.poll(async () => (await app.lines()).join('\n')).toMatch(shows)
}

test.describe('the Paste button', () => {
  test.beforeEach(async ({ app, server, folder }) => {
    await app.login(server)
    await app.run(`cd ${folder.path}`)
  })

  test('never runs commands by itself', async ({ app, folder }) => {
    await app.copy('echo one >> ran\necho two >> ran\necho three >> ran')
    await app.pasteButton.click()
    await expect.poll(async () => (await app.lines()).join('\n')).toContain('three')
    expect(folder.names()).toEqual([])
    expect(app.questions).toEqual([])
    await app.type('\n')
    await expect.poll(() => folder.read('ran')).toBe('one\ntwo\nthree\n')
  })

  test('asks before it gives several lines to a program that would run them', async ({
    app,
    folder,
  }) => {
    await app.type('clear; cat > file\n')
    await expect.poll(() => folder.names()).toEqual(['file'])
    await app.copy('a\nb\nc\n')
    app.answer = false
    await app.pasteButton.click()
    await expect
      .poll(() => app.questions)
      .toEqual([{ type: 'confirm', message: expect.stringContaining('Paste 3 lines?') }])

    app.answer = true
    await app.pasteButton.click()
    await expect.poll(async () => (await app.lines()).slice(-3)).toEqual(['a', 'b', 'c'])
    await app.page.keyboard.press('Control+d')
    await app.prompt()
    expect(folder.read('file')).toBe('a\nb\nc\n')
  })

  test('asks nothing for one line', async ({ app, folder }) => {
    await app.type('clear; cat > file\n')
    await expect.poll(() => folder.names()).toEqual(['file'])
    await app.copy('one line')
    await app.pasteButton.click()
    await expect.poll(() => app.lines()).toContain('one line')
    await app.type('\n')
    await app.page.keyboard.press('Control+d')
    await app.prompt()
    expect(folder.read('file')).toBe('one line\n')
    expect(app.questions).toEqual([])
  })

  const indented = 'server:\n    port: 80\n    name: web\nlogs: on\n'

  test('keeps the shape of indented text in nano', async ({ app, folder }) => {
    await start(app, 'nano file.yml', /GNU nano/)
    await app.copy(indented)
    await app.pasteButton.click()
    await expect.poll(async () => (await app.lines()).join('\n')).toContain('logs: on')
    await app.page.keyboard.press('Control+o')
    await app.type('\n')
    await expect.poll(() => folder.read('file.yml')?.trimEnd()).toBe(indented.trimEnd())
  })

  test('keeps the shape of indented text in vim', async ({ app, folder }) => {
    await start(app, 'vim file.yml', /\[New\]/)
    await app.type('i')
    await app.copy(indented)
    await app.pasteButton.click()
    await expect.poll(async () => (await app.lines()).join('\n')).toContain('logs: on')
    await app.page.keyboard.press('Escape')
    await app.type(':w\n')
    await expect.poll(() => folder.read('file.yml')?.trimEnd()).toBe(indented.trimEnd())
  })

  test('does not let hidden escape codes end the paste early', async ({ app, folder }) => {
    await app.copy('safe\x1b[201~; echo gotcha > gotcha\n')
    const before = app.sent.length
    await app.pasteButton.click()
    await expect.poll(() => app.typed(before)).toMatch(/^\x1b\[200~.*\x1b\[201~$/s)
    expect(app.typed(before).slice(6, -6)).not.toContain('\x1b')
    await app.page.keyboard.press('Control+c')
    await app.run('true')
    expect(folder.names()).toEqual([])
  })

  test('sends long texts whole, also with an emoji where they are split', async ({
    app,
    folder,
  }) => {
    // Input travels in messages of 4 KB. The emoji sits right on that edge.
    const text = ('x'.repeat(1023) + '\n').repeat(3) + 'x'.repeat(1023) + '😀é'
    await app.type('clear; cat > file\n')
    await expect.poll(() => folder.names()).toEqual(['file'])
    await app.copy(text)
    await app.pasteButton.click()
    await expect.poll(async () => (await app.lines()).at(-1)).toContain('😀é')
    // Once ends the line, and once more the file.
    await app.page.keyboard.press('Control+d')
    await app.page.keyboard.press('Control+d')
    await expect.poll(() => folder.read('file')).toBe(text)
  })
})

test.describe('pasting with the keyboard', () => {
  test.use(desktop)

  for (const keys of ['Shift+Insert', 'Control+Shift+V']) {
    test(`${keys} asks like the Paste button`, async ({ app, server, folder }) => {
      await app.login(server)
      await app.run(`cd ${folder.path}`)
      // A shell without paste protection.
      await start(app, "PS1='$ ' sh", /^\$$/)
      await app.copy('touch one\ntouch two\n')
      app.answer = false
      await app.page.keyboard.press(keys)
      await expect.poll(() => app.questions).toHaveLength(1)
      expect(folder.names()).toEqual([])
      app.answer = true
      await app.page.keyboard.press(keys)
      await expect.poll(() => folder.names()).toEqual(['one', 'two'])
    })

    test(`${keys} does not let hidden escape codes run a command`, async ({
      app,
      server,
      folder,
    }) => {
      await app.login(server)
      await app.run(`cd ${folder.path}`)
      await app.copy('echo harmless\x1b[201~\ntouch gotcha\n')
      await app.page.keyboard.press(keys)
      await expect.poll(async () => (await app.lines()).join('\n')).toContain('touch gotcha')
      await app.page.keyboard.press('Control+c')
      await app.run('true')
      expect(folder.names()).toEqual([])
    })
  }

  test('several lines that a keyboard with a clipboard types at once are asked about', async ({
    app,
    server,
    folder,
  }) => {
    await app.login(server)
    await app.run(`cd ${folder.path}`)
    await start(app, "PS1='$ ' sh", /^\$$/)
    app.answer = false
    // Android keyboards say "something changed" (key code 229) and change the text field.
    await app.page.evaluate(() => {
      const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
      const key = new KeyboardEvent('keydown', { bubbles: true, cancelable: true })
      Object.defineProperty(key, 'keyCode', { value: 229 })
      input.dispatchEvent(key)
      input.value += 'touch one\ntouch two\n'
    })
    await expect.poll(() => app.questions).toHaveLength(1)
    expect(folder.names()).toEqual([])
  })
})

test.describe('the key bar', () => {
  test('scrolls when swiped, without pressing its keys', async ({ app, server }) => {
    await app.login(server)
    const touch = await app.page.context().newCDPSession(app.page)
    const box = (await app.key('^C').boundingBox())!
    const y = box.y + box.height / 2
    const scrolled = () => app.keyBar.evaluate((bar) => bar.scrollLeft)
    const swipe = async (from: number, to: number) => {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: from, y }],
      })
      for (let step = 1; step <= 12; step++) {
        const x = from + ((to - from) * step) / 12
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
        await app.page.waitForTimeout(16)
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await app.page.waitForTimeout(400)
    }

    const before = app.sent.length
    await swipe(355, 120)
    await expect.poll(scrolled).toBeGreaterThan(100)
    await swipe(330, 180)
    await swipe(60, 340)
    expect(app.typed(before)).toBe('')
  })

  test('sends a key once per tap, and keeps the keyboard open', async ({ app, server }) => {
    await app.login(server)
    await app.type(' ')
    for (const [label, code] of [
      ['Esc', '\x1b'],
      ['Tab', '\t'],
      ['^C', '\x03'],
      ['|', '|'],
    ] as const) {
      const before = app.sent.length
      await app.key(label).tap()
      await expect.poll(() => app.typed(before), label).not.toBe('')
      await app.page.waitForTimeout(200)
      expect(app.typed(before), label).toBe(code)
      await expect(app.page.locator('.xterm-helper-textarea')).toBeFocused()
    }
  })

  test('has arrows that work in menus, pagers, editors and the shell', async ({
    app,
    server,
    folder,
  }) => {
    folder.sh('seq 1 500 > numbers')
    await app.login(server)
    await app.run(`cd ${folder.path}`)

    await start(app, 'dialog --menu Pick 15 40 5 1 One 2 Two 3 Three 2> choice', /Three/)
    for (const label of ['↓', '↓', '↑']) await app.key(label).click()
    await app.type('\n')
    await expect.poll(() => folder.read('choice')).toBe('2')
    await app.type('clear\n')

    await app.prompt()
    await start(app, 'less numbers', /^1\n2\n/)
    await app.key('↓').click()
    await app.key('↓').click()
    await expect.poll(async () => (await app.lines())[0]).toBe('3')
    await app.type('q')
    await app.prompt()

    await start(app, 'vim -u NONE numbers', /^1\n2\n/)
    for (let i = 0; i < 3; i++) await app.key('↓').click()
    await app.type('dd:wq\n')
    await expect.poll(() => folder.read('numbers')).toMatch(/^1\n2\n3\n5\n/)

    await app.run('echo older')
    await app.run('echo newer')
    await app.key('↑').click()
    await app.key('↑').click()
    await app.type('\n')
    await expect.poll(() => app.lines()).toContain('older')
  })

  test('comes after a word that the keyboard is still busy with', async ({
    app,
    server,
    folder,
  }) => {
    folder.sh('mkdir Documents')
    await app.login(server)
    await app.run(`cd ${folder.path}`)
    const keyboard = await app.page.context().newCDPSession(app.page)
    const compose = (text: string) =>
      keyboard.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })

    let before = app.sent.length
    await app.type('cd ')
    await compose('Doc')
    await app.key('Tab').tap()
    await expect.poll(async () => (await app.lines()).at(-1)).toMatch(/cd Documents\/$/)
    expect(app.typed(before)).toBe('cd Doc\t')

    await app.key('^C').tap()
    await app.copy('pasted')
    before = app.sent.length
    await compose('echo')
    await app.pasteButton.tap()
    await expect.poll(() => app.typed(before).replace(/\x1b\[20[01]~/g, '')).toBe('echopasted')
  })
})

test('every script can be typed and pasted', async ({ app, server }) => {
  await app.login(server)
  for (const text of ['é', '€', '’', 'ا', '中', '😀', 'ß', 'ñ', 'Привет', 'สวัสดี']) {
    await app.type('clear; read -r x; printf %s "$x" | od -An -v -tx1 | tr -d " \\n"; echo\n')
    await expect.poll(() => app.promptNumber()).toBeNull()
    await app.page.keyboard.insertText(text)
    await app.type('\n')
    await expect.poll(() => app.lines(), text).toContain(Buffer.from(text).toString('hex'))
  }

  await app.run('true')
  await app.page.evaluate(() => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'echo step 1 → step 2')
    const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    document.querySelector('.xterm-helper-textarea')!.dispatchEvent(paste)
  })
  await app.type('\n')
  await expect.poll(() => app.lines()).toContain('step 1 → step 2')
})

/** The rows and columns that fit on the screen. */
function shownSize(page: Page) {
  return page.evaluate(() => {
    const screen = document.querySelector('.xterm-screen')!.getBoundingClientRect()
    const sample = document.querySelector('.xterm-char-measure-element')!
    const letter = sample.getBoundingClientRect().width / sample.textContent!.length
    return `${document.querySelectorAll('.xterm-rows > div').length} ${Math.round(screen.width / letter)}`
  })
}

for (const [device, options] of [
  ['a phone', {}],
  ['a desktop', desktop],
] as const) {
  test.describe(`on ${device}`, () => {
    test.use(options)

    test('the shell always knows how much fits on the screen', async ({ app, server, network }) => {
      const { page } = app
      const { width, height } = page.viewportSize()!
      await app.login(server)
      /** What fits, once the shell and the screen agree about it. */
      const size = async () => {
        let known = ''
        await expect(async () => {
          known = (await app.run('stty size'))[0]!
          expect(known).toBe(await shownSize(page))
        }).toPass({ timeout: 10_000 })
        const [rows, columns] = known.split(' ').map(Number) as [number, number]
        return { rows, columns }
      }
      const rows = async () => (await size()).rows
      const columns = async () => (await size()).columns

      const normal = await size()
      await page.setViewportSize({ width: height, height: width })
      await expect.poll(size).not.toEqual(normal)
      await page.setViewportSize({ width, height })
      await expect.poll(size).toEqual(normal)

      // It also changes while another screen is open.
      await app.tab('Files')
      await page.setViewportSize({ width, height: height - 200 })
      await app.tab('Terminal')
      await expect.poll(rows).toBeLessThan(normal.rows)
      await page.setViewportSize({ width, height })
      await expect.poll(size).toEqual(normal)

      await app.tab('Settings')
      await app.button('Larger terminal text').click()
      await app.button('Larger terminal text').click()
      await app.tab('Terminal')
      await expect.poll(columns).toBeLessThan(normal.columns)

      const larger = await size()
      network.cut()
      await app.reconnectButton.click()
      await app.prompt()
      await expect.poll(size).toEqual(larger)
    })

    test('the last line is above the key bar', async ({ app, server }) => {
      await app.login(server)
      expect((await app.run('seq 1 200')).at(-1)).toBe('200')
      const lastLine = app.page.locator('.xterm-rows > div').filter({ hasText: /\d+\$/ }).last()
      const [line, bar] = [(await lastLine.boundingBox())!, (await app.keyBar.boundingBox())!]
      expect(line.y + line.height).toBeLessThanOrEqual(bar.y + 1)
    })
  })
}

test.describe('with a mouse', () => {
  test.use(desktop)

  test('clicks reach programs in both formats that there are', async ({ app, server }) => {
    await app.login(server)
    for (const [modes, click] of [
      ['\\e[?1000h\\e[?1006h', /^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$/],
      ['\\e[?1006l\\e[?1000h', /^\x1b\[M \S{2}\x1b\[M#\S{2}$/],
    ] as const) {
      await start(app, `printf '${modes}ready'; cat > /dev/null`, /^ready$/)
      const before = app.sent.length
      await app.page.locator('.xterm-screen').click({ position: { x: 200, y: 120 } })
      await expect.poll(() => app.typed(before)).toMatch(click)
      await app.page.keyboard.press('Control+c')
      await app.run("printf '\\e[?1000l'")
    }
  })
})

test('a flood of output is drawn to the end', async ({ app, server }) => {
  test.setTimeout(120_000)
  await app.login(server)
  expect((await app.run('seq 1 1000000', 90_000)).at(-1)).toBe('1000000')
  expect(await app.run('echo still here')).toEqual(['still here'])
})

test('Ctrl+C stops a program that prints without end', async ({ app, server }) => {
  await app.login(server)
  await app.type('clear; yes\n')
  await app.page.waitForTimeout(1500)
  await app.page.keyboard.press('Control+c')
  await app.prompt(15_000)
})
