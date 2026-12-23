// Uses the web app like someone with a phone would.

import { basename } from 'node:path'
import { type Locator, type Page, type WebSocket, expect } from '@playwright/test'
import type { ClientMessage, KnownHost, ServerMessage, ServerProfile } from '@tapssh/shared'
import { HOST, PASSWORD, USERNAME } from './machine'

export interface LoginForm {
  host?: string
  port?: number
  username?: string
  password?: string
  key?: string
  passphrase?: string
  /** What to call the server. */
  name?: string
}

/** From this width on, the app shows everything side by side. */
const LARGE_SCREEN = 1024

export class App {
  readonly sent: ClientMessage[] = []
  readonly received: ServerMessage[] = []
  readonly scriptErrors: string[] = []
  /** How often the page has loaded. */
  loads = 0
  /** How often the browser warned that leaving the page loses something. */
  warnings = 0
  private readonly sockets = new Set<WebSocket>()

  /** What is on top of everything else: a page, a menu or a question. */
  readonly dialog: Locator
  // Servers
  /** The ones under "Servers". */
  readonly servers: Locator
  /** The sessions under "Running now". */
  readonly running: Locator
  readonly newServerButton: Locator
  readonly connectButton: Locator
  readonly trustButton: Locator
  // Terminal
  /** Each row of keys. */
  readonly keyBar: Locator
  readonly pasteButton: Locator
  /** The strip above the terminal while there is no connection. */
  readonly offline: Locator
  readonly tryNowButton: Locator
  // Files
  readonly editor: Locator
  readonly saveButton: Locator
  /** "Saved 21:12" */
  readonly saved: Locator
  readonly closeButton: Locator
  /** The strip above the files with changes that aren't on the server. */
  readonly unsaved: Locator

  constructor(readonly page: Page) {
    this.dialog = page.locator('dialog[open]').last()
    const list = (name: string) =>
      page.getByRole('region', { name, exact: true }).getByRole('listitem')
    this.servers = list('Servers')
    this.running = list('Running now')
    // A large screen without any servers has both.
    this.newServerButton = this.button(/^(New server|Add your first server)$/).first()
    this.connectButton = this.dialog.getByRole('button', { name: 'Connect', exact: true })
    this.trustButton = this.button('It matches, continue')
    this.keyBar = page.getByRole('toolbar')
    this.pasteButton = this.key('Paste')
    this.offline = page.getByRole('status').filter({ hasText: 'No signal' })
    this.tryNowButton = this.button('Try now')
    this.editor = page.locator('.cm-content').filter({ visible: true })
    this.saveButton = this.button('Save')
    this.saved = page.getByText(/^Saved \d\d:\d\d$/)
    this.closeButton = this.button('Close the file')
    this.unsaved = page.getByText('Not saved yet:')

    page.on('load', () => this.loads++)
    page.on('pageerror', (error) => this.scriptErrors.push(error.message))
    page.on('websocket', (socket) => {
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
      const collect = (into: unknown[]) => (frame: { payload: string | Buffer }) =>
        into.push(JSON.parse(frame.payload.toString()))
      socket.on('framesent', collect(this.sent))
      socket.on('framereceived', collect(this.received))
    })
    // The app has its own questions. The browser asks only this one.
    page.on('dialog', async (dialog) => {
      expect(dialog.type()).toBe('beforeunload')
      this.warnings++
      await dialog.accept()
    })
  }

  async open(url: string): Promise<void> {
    await this.page.goto(url)
    await expect(this.page.getByRole('heading', { name: 'TapSSH' })).toBeVisible()
  }

  /** Opens the app in another tab of the same browser. */
  async openTab(): Promise<App> {
    const tab = new App(await this.page.context().newPage())
    await tab.open(new URL(this.page.url()).origin)
    return tab
  }

  button(name: string | RegExp): Locator {
    return this.page.getByRole('button', { name, exact: true })
  }

  /** A field of what is on top. */
  field(label: string | RegExp): Locator {
    return this.dialog.getByLabel(label, { exact: true })
  }

  private isLarge(): boolean {
    return this.page.viewportSize()!.width >= LARGE_SCREEN
  }

  /** Adds to the database of the app what earlier visits would have left there. */
  async remember(rows: { profiles?: ServerProfile[]; knownHosts?: KnownHost[] }): Promise<void> {
    await this.page.evaluate(
      (rows) =>
        new Promise<void>((resolve) => {
          const opening = indexedDB.open('tapssh')
          opening.onsuccess = () => {
            const database = opening.result
            const transaction = database.transaction(Object.keys(rows), 'readwrite')
            for (const [table, added] of Object.entries(rows)) {
              for (const row of added) transaction.objectStore(table).put(row)
            }
            transaction.oncomplete = () => {
              database.close()
              resolve()
            }
          }
        }),
      rows,
    )
    await this.page.reload()
  }

  /** Stops the page for a while, as a phone does that nobody is using. */
  async sleep(ms: number): Promise<void> {
    // Chrome has a "frozen" state for this, but a page under test runs on in it.
    const debug = await this.page.context().newCDPSession(this.page)
    await debug.send('Debugger.enable')
    const stopped = new Promise((resolve) => debug.once('Debugger.paused', resolve))
    await debug.send('Debugger.pause')
    await stopped
    await new Promise((resolve) => setTimeout(resolve, ms))
    await debug.send('Debugger.resume')
    await debug.detach()
  }

  /** Comes back to the page, like someone who picks up their phone. */
  async lookAgain(): Promise<void> {
    await this.page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
  }

  /** The addresses of the WebSockets that are open now. */
  openSockets(): string[] {
    return [...this.sockets].map((socket) => socket.url())
  }

  /** How often the terminal has caught up with the session. */
  timesResumed(): number {
    return this.received.filter((message) => message.type === 'resumed').length
  }

  sessionId(): Promise<string> {
    return this.page.evaluate(
      () => JSON.parse(sessionStorage.getItem('tapssh.session.v1')!).sessionId,
    )
  }

  // ───────── Questions, menus and pages ─────────

  /** Something that the app asks, by its title. */
  question(title: string | RegExp): Locator {
    return this.page.getByRole('alertdialog', { name: title })
  }

  /** Presses one of the buttons below a question. */
  async answer(title: string | RegExp, button: string): Promise<void> {
    await this.question(title).getByRole('button', { name: button, exact: true }).click()
    await expect(this.question(title)).toBeHidden()
  }

  /** Answers a question that wants a text. */
  async answerWith(title: string | RegExp, text: string): Promise<void> {
    await this.question(title).getByRole('textbox').fill(text)
    await this.page.keyboard.press('Enter')
    await expect(this.question(title)).toBeHidden()
  }

  /** There is no question waiting for an answer. */
  async asksNothing(): Promise<void> {
    await expect(this.page.getByRole('alertdialog')).toHaveCount(0)
  }

  /** Chooses something in the menu that is open. */
  async choose(what: string | RegExp): Promise<void> {
    await this.dialog.getByRole('button', { name: what, exact: true }).click()
  }

  async openSettings(page?: 'Key bar' | 'Trusted servers'): Promise<void> {
    await this.home()
    await this.button('Settings').click()
    if (page) await this.choose(new RegExp(`^${page}`))
  }

  async closePage(): Promise<void> {
    await this.choose(/^(Back|Close)$/)
  }

  // ───────── Servers ─────────

  /** Goes to the list of servers, which a large screen always shows. */
  async home(): Promise<void> {
    const back = this.button('Back to servers')
    if (await back.isVisible()) await back.click()
    await expect(this.page.getByRole('heading', { name: 'TapSSH' })).toBeVisible()
  }

  /** Goes back to the session that this tab shows, or to another one that is running. */
  async continue(name: string): Promise<void> {
    await this.button(`Continue ${name}`).click()
  }

  /** Fills in what is given, and leaves the rest as it is. */
  async fillForm(form: LoginForm): Promise<void> {
    const { host, port, username, password, key, passphrase, name } = form
    if (username !== undefined) await this.field('User').fill(username)
    if (host !== undefined) await this.field('Host').fill(host)
    if (port !== undefined) await this.field('Port').fill(String(port))
    if (password !== undefined) {
      await this.choose('Password')
      await this.field('Password').fill(password)
    }
    if (key !== undefined) {
      await this.choose('Private key')
      await this.pickKey(key)
      await expect(this.dialog.getByText(/ is ready, /)).toBeVisible()
    }
    if (passphrase !== undefined) await this.field(/^Passphrase/).fill(passphrase)
    if (name !== undefined) await this.field(/^Name/).fill(name)
  }

  async pickKey(key: string, name = 'id_ed25519'): Promise<void> {
    const file = { name, mimeType: 'application/octet-stream', buffer: Buffer.from(key) }
    await this.dialog.locator('input[type=file]').setInputFiles(file)
  }

  /** Fills in the form for a new server and presses Connect, as the test user unless told otherwise. */
  async startLogin(form: LoginForm): Promise<void> {
    if (!(await this.page.getByRole('dialog', { name: 'New server' }).isVisible())) {
      await this.home()
      await this.newServerButton.click()
    }
    const secret = form.key === undefined ? { password: PASSWORD } : {}
    await this.fillForm({ host: HOST, username: USERNAME, ...secret, ...form })
    await this.connectButton.click()
  }

  /** Logs in and waits for the shell. */
  async login(form: LoginForm): Promise<void> {
    await this.startLogin(form)
    // It doesn't ask about a server that it knows.
    await expect
      .poll(
        async () => (await this.trustButton.isVisible()) || (await this.promptNumber()) !== null,
      )
      .toBe(true)
    if (await this.trustButton.isVisible()) await this.trustButton.click()
    await this.prompt()
  }

  /** Taps a server in the list, and logs in there. */
  async loginAgain(name: string, password = PASSWORD): Promise<void> {
    await this.servers.filter({ hasText: name }).getByRole('button').first().click()
    await this.field('Password').fill(password)
    await this.connectButton.click()
    await this.prompt()
  }

  /** Waits until a login has failed, and returns what the app says about it. */
  async loginProblem(timeout = 15_000): Promise<string> {
    const problem = this.dialog.getByRole('alert')
    await expect(problem).toBeVisible({ timeout })
    return problem.innerText()
  }

  /** Presses Disconnect. The app asks before it does that. */
  async pressDisconnect(): Promise<void> {
    if (!this.isLarge()) await this.openSessionMenu()
    await this.button(/^Disconnect/).click()
  }

  async disconnect(): Promise<void> {
    await this.pressDisconnect()
    await this.answer(/^End the session on/, 'End session')
  }

  /** Waits until the app says that the session has ended, and returns why. */
  async sessionEnded(timeout = 15_000): Promise<string> {
    const panel = this.page.getByRole('region', { name: 'Session ended' })
    await expect(panel).toBeVisible({ timeout })
    return panel.getByRole('status').innerText()
  }

  // ───────── Terminal ─────────

  /** Shows the terminal or the files. A large screen shows both. */
  async tab(name: 'Terminal' | 'Files'): Promise<void> {
    if (this.isLarge()) return
    const tabs = this.page.getByRole('group', { name: 'View' })
    // On its side, a phone only has a button for the other one.
    const bar = this.page.getByRole('navigation', { name: 'Workspace' })
    await expect(tabs.or(bar)).toBeVisible()
    const button = tabs.or(bar).getByRole('button', { name, exact: true })
    if (await button.isVisible()) await button.click()
  }

  /** Opens the menu behind the name of the server, on a phone. */
  async openSessionMenu(): Promise<void> {
    await this.button(/^Sessions, now/).click()
  }

  /** The lines on the screen that have something on them. */
  async lines(): Promise<string[]> {
    const rows = await this.page.locator('.xterm-rows > div').allTextContents()
    return rows.map((row) => row.replaceAll('\u00a0', ' ').trimEnd()).filter(Boolean)
  }

  /** The number in the prompt, or null while a program runs or something else is in front. */
  async promptNumber(): Promise<number | null> {
    if (await this.page.locator('dialog[open], [inert] .xterm').count()) return null
    const prompt = /^(\d+)\$$/.exec((await this.lines()).at(-1) ?? '')
    return prompt && Number(prompt[1])
  }

  /** Waits for the prompt, and returns its number. */
  async prompt(timeout?: number): Promise<number> {
    let number: number | null = null
    await expect
      .poll(async () => (number = await this.promptNumber()), {
        message: 'waiting for a prompt',
        timeout,
      })
      .not.toBeNull()
    return number!
  }

  /** Types into the terminal. A line break stands for Enter. */
  async type(text: string): Promise<void> {
    await this.page.locator('.xterm-helper-textarea').focus()
    await this.page.keyboard.type(text)
  }

  /** Runs a command on an empty screen, and returns the lines that it printed. */
  async run(command: string, timeout?: number): Promise<string[]> {
    const number = await this.prompt()
    await this.type(`clear; ${command}\n`)
    const done = { message: `waiting for "${command}"`, timeout, intervals: [50, 100, 250] }
    await expect.poll(() => this.promptNumber(), done).toBe(number + 1)
    return (await this.lines()).slice(0, -1)
  }

  /** What reached the shell since message number `start`. */
  typed(start = 0): string {
    return this.sent
      .slice(start)
      .map((message) =>
        message.type === 'terminal.input' ? Buffer.from(message.data, 'base64').toString() : '',
      )
      .join('')
  }

  key(label: string | RegExp): Locator {
    return this.keyBar.getByRole('button', { name: label, exact: true })
  }

  /** Puts a text on the clipboard. */
  async copy(text: string): Promise<void> {
    await this.page.evaluate((text) => navigator.clipboard.writeText(text), text)
  }

  copied(): Promise<string> {
    return this.page.evaluate(() => navigator.clipboard.readText())
  }

  // ───────── Files ─────────

  /** Goes to a folder in Files by typing where it is. */
  async browse(path: string): Promise<void> {
    await this.tab('Files')
    await this.button(/^Folder /).click()
    await this.choose('Type a path')
    await this.answerWith('Go to a folder', path)
    await this.isIn(basename(path))
  }

  /** Waits until Files shows a folder with this name. */
  async isIn(folder: string): Promise<void> {
    await expect(this.button(/^Folder /)).toHaveAccessibleName(
      new RegExp(`^Folder (.*/)?${folder}, choose`),
    )
  }

  entry(name: string): Locator {
    return this.page
      .getByRole('listitem')
      .filter({ has: this.page.getByText(name, { exact: true }) })
  }

  async openEntry(name: string): Promise<void> {
    await this.entry(name).getByRole('button').first().click()
  }

  /** Chooses something from the menu of a file or folder. */
  async action(name: string, what: string): Promise<void> {
    await this.button(`More for ${name}`).click()
    await this.choose(what)
    if (what !== 'Delete') return
    await expect(this.dialog.getByText(/^Delete (file|folder)\?/)).toBeVisible()
    await this.choose('Delete')
  }

  /** Uploads files, given as their names with what is in them. */
  async upload(files: { [name: string]: string | Buffer }): Promise<void> {
    await this.page.getByLabel('Files to upload').setInputFiles(
      Object.entries(files).map(([name, contents]) => ({
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(contents),
      })),
    )
  }

  async refresh(): Promise<void> {
    await this.button('Sort').click()
    await this.choose('Refresh')
  }

  /** Opens a file of a folder in the editor. */
  async edit(folder: { path: string }, name: string): Promise<void> {
    await this.browse(folder.path)
    await this.openEntry(name)
    await expect(this.editor).toBeVisible()
  }

  /** Opens a file from the strip with unsaved changes. */
  async openUnsaved(path: string): Promise<void> {
    await expect(this.unsaved).toBeVisible()
    await this.button(new RegExp(`(^|/)${basename(path)}$`)).click()
    await expect(this.editor).toBeVisible()
  }

  editorText(): Promise<string> {
    return this.editor.evaluate((editor) =>
      [...editor.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n'),
    )
  }

  /** Types at the end of the open file. */
  async append(text: string): Promise<void> {
    await this.editor.click()
    await this.page.keyboard.press('Control+End')
    await this.page.keyboard.type(text)
  }

  async save(): Promise<void> {
    await this.saveButton.click()
    await expect(this.saved).toBeVisible()
    await expect(this.saveButton).toBeDisabled()
  }
}
