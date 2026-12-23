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
    await app.asksNothing()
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
    await app.pasteButton.click()
    await app.answer('Paste 3 lines?', 'Cancel')
    expect(await app.lines()).not.toContain('b')

    await app.pasteButton.click()
    await app.answer('Paste 3 lines?', 'Paste')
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
    await app.answer('Paste 4 lines?', 'Paste')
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
      await app.page.keyboard.press(keys)
      await app.answer('Paste 2 lines?', 'Cancel')
      expect(folder.names()).toEqual([])
      await app.page.keyboard.press(keys)
      await app.answer('Paste 2 lines?', 'Paste')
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
    // Android keyboards say "something changed" (key code 229) and change the text field.
    await app.page.evaluate(() => {
      const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!
      const key = new KeyboardEvent('keydown', { bubbles: true, cancelable: true })
      Object.defineProperty(key, 'keyCode', { value: 229 })
      input.dispatchEvent(key)
      input.value += 'touch one\ntouch two\n'
    })
    await app.answer('Paste 2 lines?', 'Cancel')
    expect(folder.names()).toEqual([])
  })
})

test.describe('the key bar', () => {
  test('scrolls when swiped, without pressing its keys', async ({ app, server }) => {
    await app.login(server)
    const touch = await app.page.context().newCDPSession(app.page)
    const row = app.keyBar.last()
    const box = (await row.boundingBox())!
    const y = box.y + box.height / 2
    const scrolled = () => row.evaluate((row) => row.scrollLeft)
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
    await expect.poll(() => app.typed()).toMatch(/ $/)
    for (const [label, code] of [
      ['Esc', '\x1b'],
      ['Tab', '\t'],
      ['Pipe', '|'],
      ['Slash', '/'],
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

    // It throws away what is typed before its buttons are there.
    await start(app, 'dialog --menu Pick 15 40 5 1 One 2 Two 3 Three 2> choice', /< *OK *>/)
    for (const label of ['Down', 'Down', 'Up']) await app.key(label).click()
    await app.type('\n')
    await expect.poll(() => folder.read('choice')).toBe('2')
    await app.type('clear\n')

    await app.prompt()
    await start(app, 'less numbers', /^1\n2\n/)
    await app.key('Down').click()
    await app.key('Down').click()
    await expect.poll(async () => (await app.lines())[0]).toBe('3')
    await app.type('q')
    await app.prompt()

    await start(app, 'vim -u NONE numbers', /^1\n2\n/)
    for (let i = 0; i < 3; i++) await app.key('Down').click()
    await app.type('dd:wq\n')
    await expect.poll(() => folder.read('numbers')).toMatch(/^1\n2\n3\n5\n/)

    await app.run('echo older')
    await app.run('echo newer')
    await app.key('Up').click()
    await app.key('Up').click()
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

    await app.key('Ctrl').tap()
    await app.key('Ctrl C, stop').tap()
    await app.copy('pasted')
    before = app.sent.length
    await compose('echo')
    await app.pasteButton.tap()
    await expect.poll(() => app.typed(before).replace(/\x1b\[20[01]~/g, '')).toBe('echopasted')
  })
})

test.describe('Ctrl and Alt of the key bar', () => {
  test.beforeEach(async ({ app, server }) => {
    await app.login(server)
    await app.type('')
  })

  test('work with one key, whether it comes from the bar or from a keyboard', async ({ app }) => {
    const hint = app.page.getByText(/ held for the next key\./)
    for (const [held, key, code] of [
      ['Ctrl', 'c', '\x03'],
      ['Ctrl', 'E', '\x05'],
      ['Alt', 'b', '\x1bb'],
    ] as const) {
      const before = app.sent.length
      await app.key(held).tap()
      await expect(hint).toBeVisible()
      await app.page.keyboard.type(`${key}x`)
      await expect(hint).toBeHidden()
      await expect.poll(() => app.typed(before), `${held} ${key}`).toBe(`${code}x`)
      await expect(app.page.locator('.xterm-helper-textarea')).toBeFocused()
    }

    const before = app.sent.length
    await app.key('Ctrl').tap()
    await app.key('Ctrl L, clear').tap()
    await expect(app.key('Paste'), 'the usual row is back').toBeVisible()
    await app.key('Ctrl').tap()
    await app.key('Left').tap()
    await expect.poll(() => app.typed(before)).toBe('\f\x1b[1;5D')
  })

  test('stay when they are pressed twice', async ({ app }) => {
    const before = app.sent.length
    await app.key('Ctrl').tap()
    await app.key('Ctrl').tap()
    await expect(app.page.getByText('Ctrl is held until you tap it again.')).toBeVisible()
    await app.page.keyboard.type('ae')
    await app.key('Ctrl U').tap()
    await app.key('Ctrl, kept').tap()
    await app.page.keyboard.type('a')
    await expect.poll(() => app.typed(before)).toBe('\x01\x05\x15a')
  })

  test('leave the line in sight that is written to', async ({ app }) => {
    const hint = app.page.getByText(/ held for the next key\./)
    await app.type('sleep 1; seq 99\n')
    await app.key('Ctrl').tap()
    await expect(hint).toBeVisible()
    await expect.poll(app.lines.bind(app)).toContain('99')
    const cursor = app.page.locator('.xterm-cursor')
    await expect
      .poll(async () => {
        const [line, strip] = [await cursor.boundingBox(), await hint.locator('..').boundingBox()]
        return strip!.y - line!.y - line!.height
      })
      .toBeGreaterThanOrEqual(0)
  })

  test('work with a keyboard that suggests words', async ({ app }) => {
    const keyboard = await app.page.context().newCDPSession(app.page)
    const compose = (text: string) =>
      keyboard.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
    const hint = app.page.getByText(/ held for the next key\./)
    const before = app.sent.length
    await app.key('Ctrl').tap()
    await expect(hint).toBeVisible()
    await compose('u')
    await expect.poll(() => app.typed(before)).toBe('\x15')
    // Pressed in the middle of a word, it is for the letter that follows.
    await compose('ec')
    await app.key('Ctrl').tap()
    await expect(hint).toBeVisible()
    await compose('a')
    await expect(hint).toBeHidden()
    await app.page.keyboard.press('Enter')
    await expect.poll(() => app.typed(before)).toBe('\x15ec\x01\r')
  })
})

test('an arrow that is held down repeats', async ({ app, server }) => {
  await app.login(server)
  await app.type('echo 123456789')
  const before = app.sent.length
  const box = (await app.key('Left').boundingBox())!
  await app.page.mouse.move(box.x + 20, box.y + 20)
  await app.page.mouse.down()
  await app.page.waitForTimeout(900)
  await app.page.mouse.up()
  await app.page.waitForTimeout(100) // The last one may still be on its way.
  const presses = () => app.typed(before).split('\x1b[D').length - 1
  const pressed = presses()
  expect(pressed).toBeGreaterThan(3)
  await app.page.waitForTimeout(300)
  expect(presses(), 'and stops with the finger').toBe(pressed)
})

test.describe('the text of the terminal', () => {
  test('can be selected on a page of its own', async ({ app, server }) => {
    const { page } = app
    await app.login(server)
    await app.run('seq 1 200; printf "%0100d\\n" 7')
    await app.key('Copy').tap()
    await expect(page.getByRole('dialog', { name: 'Select and copy' })).toBeVisible()
    const text = page.locator('dialog pre')
    await expect(text, 'a long line is one line').toContainText(`${'0'.repeat(99)}7`)
    await app.choose('Copy selection')
    await expect(page.getByText('Hold your finger on a word to select it')).toBeVisible()

    await text.evaluate((text) => {
      const at = text.textContent!.indexOf('\n150\n') + 1
      getSelection()!.setBaseAndExtent(text.firstChild!, at, text.firstChild!, at + 7)
    })
    await app.choose('Copy selection')
    await expect(text).toBeHidden()
    await expect.poll(() => app.copied()).toBe('150\n151')

    await app.openSessionMenu()
    await app.choose('Select and copy text')
    await app.choose('Copy all')
    await expect.poll(() => app.copied()).toMatch(/^1\n2\n3\n[^]*\n200\n0{99}7\n\d+\$$/)
  })
})

test('every script can be typed and pasted', async ({ app, server }) => {
  await app.login(server)
  for (const text of ['é', '€', '’', 'ا', '中', '😀', 'ß', 'ñ', 'Привет', 'สวัสดี']) {
    await app.type('clear; read -rp Now: x; printf %s "$x" | od -An -v -tx1 | tr -d " \\n"; echo\n')
    // Before that, Enter doesn't reach `read` as the end of a line.
    await expect.poll(() => app.lines()).toEqual(['Now:'])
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

      // It also changes while the files are open.
      await app.tab('Files')
      await page.setViewportSize({ width, height: height - 200 })
      await app.tab('Terminal')
      await expect.poll(rows).toBeLessThan(normal.rows)
      await page.setViewportSize({ width, height })
      await expect.poll(size).toEqual(normal)

      await app.openSettings()
      await app.button('Larger terminal text').click()
      await app.button('Larger terminal text').click()
      await app.closePage()
      if (device === 'a phone') await app.continue('tester@testbox')
      await expect.poll(columns).toBeLessThan(normal.columns)

      const larger = await size()
      const resumed = app.timesResumed()
      network.cut()
      await expect.poll(() => app.timesResumed()).toBeGreaterThan(resumed)
      await expect.poll(size).toEqual(larger)
    })

    test('the last line is in sight', async ({ app, server }) => {
      await app.login(server)
      expect((await app.run('seq 1 200')).at(-1)).toBe('200')
      const lastLine = app.page.locator('.xterm-rows > div').filter({ hasText: /\d+\$/ }).last()
      const line = (await lastLine.boundingBox())!
      const end =
        device === 'a phone'
          ? (await app.keyBar.first().boundingBox())!.y
          : app.page.viewportSize()!.height
      expect(line.y + line.height).toBeLessThanOrEqual(end + 1)
      if (device === 'a desktop') await expect(app.keyBar).toHaveCount(0)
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
