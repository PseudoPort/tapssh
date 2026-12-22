// Uses the web app like someone with a phone would.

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
  alias?: string
}

export class App {
  /** What the browser asked in a dialog, such as "Discard your changes?". */
  readonly questions: { type: string; message: string }[] = []
  /** The answer to the next ones: yes, no, or a text. */
  answer: boolean | string = true

  readonly sent: ClientMessage[] = []
  readonly received: ServerMessage[] = []
  readonly scriptErrors: string[] = []
  /** How often the page has loaded. */
  loads = 0
  private readonly sockets = new Set<WebSocket>()

  // Connect
  readonly connectButton: Locator
  readonly trustButton: Locator
  /** The servers under "Recent". */
  readonly recent: Locator
  /** The sessions under "Running sessions". */
  readonly running: Locator
  // Terminal
  readonly keyBar: Locator
  readonly pasteButton: Locator
  readonly reconnectButton: Locator
  readonly disconnectButton: Locator
  // Files
  readonly editor: Locator
  readonly saveButton: Locator
  readonly savedButton: Locator
  readonly closeButton: Locator

  constructor(readonly page: Page) {
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
    const rowWith = (name: string) => page.getByRole('listitem').filter({ has: button(name) })
    this.connectButton = button('Connect').first()
    this.trustButton = button('Trust and connect')
    this.recent = rowWith('Use')
    this.running = rowWith('Resume')
    this.keyBar = page.getByRole('toolbar')
    this.pasteButton = button('Paste from clipboard')
    this.reconnectButton = button('Reconnect')
    this.disconnectButton = button(/^Disconnect/)
    this.editor = page.locator('.cm-content')
    this.saveButton = button('Save')
    this.savedButton = button('Saved')
    this.closeButton = button('Close')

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
    page.on('dialog', async (dialog) => {
      const { answer } = this
      this.questions.push({ type: dialog.type(), message: dialog.message() })
      if (answer === false) await dialog.dismiss()
      else await dialog.accept(answer === true ? undefined : answer)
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

  async tab(name: 'Connect' | 'Terminal' | 'Files' | 'Settings'): Promise<void> {
    await this.tabButton(name).click()
  }

  tabButton(name: string): Locator {
    return this.page.locator('nav').getByRole('button', { name })
  }

  button(name: string | RegExp): Locator {
    return this.page.getByRole('button', { name, exact: true })
  }

  /** A field on the Connect screen. */
  field(placeholder: string | RegExp): Locator {
    return this.page.getByPlaceholder(placeholder, { exact: true })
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

  // ───────── Connect ─────────

  /** Fills in what is given, and leaves the rest as it is. */
  async fillForm({
    host,
    port,
    username,
    password,
    key,
    passphrase,
    alias,
  }: LoginForm): Promise<void> {
    if (alias !== undefined) await this.field('Alias (optional)').fill(alias)
    if (host !== undefined) await this.field('host.example.com').fill(host)
    if (port !== undefined) await this.field('22').fill(String(port))
    if (username !== undefined) await this.field('username').fill(username)
    if (password !== undefined) {
      await this.button('Password').click()
      await this.field('password').fill(password)
    }
    if (key !== undefined) {
      await this.button('Private key').click()
      await this.field(/BEGIN OPENSSH/).fill(key)
    }
    if (passphrase !== undefined) await this.field(/^passphrase/).fill(passphrase)
  }

  /** Presses Connect, as the test user unless told otherwise. */
  async startLogin(form: LoginForm): Promise<void> {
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

  /** Waits until the app says that the session has ended, and returns the reason. */
  async sessionEnded(timeout = 15_000): Promise<string> {
    const message = this.page.getByText(/^Session ended:/).filter({ visible: true })
    await expect(message).toBeVisible({ timeout })
    return message.innerText()
  }

  // ───────── Terminal ─────────

  /** The lines on the screen that have something on them. */
  async lines(): Promise<string[]> {
    const rows = await this.page.locator('.xterm-rows > div').allTextContents()
    return rows.map((row) => row.replaceAll('\u00a0', ' ').trimEnd()).filter(Boolean)
  }

  /** The number in the prompt, or null while a program runs. */
  async promptNumber(): Promise<number | null> {
    if (await this.page.locator('[inert] .xterm').count()) return null
    const prompt = /^(\d+)\$$/.exec((await this.lines()).at(-1) ?? '')
    return prompt && Number(prompt[1])
  }

  async prompt(timeout?: number): Promise<void> {
    await expect
      .poll(() => this.promptNumber(), { message: 'waiting for a prompt', timeout })
      .not.toBeNull()
  }

  /** Types into the terminal. A line break stands for Enter. */
  async type(text: string): Promise<void> {
    await this.page.locator('.xterm-helper-textarea').focus()
    await this.page.keyboard.type(text)
  }

  /** Runs a command on an empty screen, and returns the lines that it printed. */
  async run(command: string, timeout?: number): Promise<string[]> {
    await this.prompt()
    const number = (await this.promptNumber())!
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

  key(label: string): Locator {
    return this.keyBar.getByRole('button', { name: label, exact: true })
  }

  /** Puts a text on the clipboard. */
  async copy(text: string): Promise<void> {
    await this.page.evaluate((text) => navigator.clipboard.writeText(text), text)
  }

  // ───────── Files ─────────

  /** Opens a folder in Files, from the top. */
  async browse(path: string): Promise<void> {
    await this.tab('Files')
    for (const name of path.split('/').filter(Boolean)) {
      await this.openEntry(name)
      await expect(this.button(name).first()).toBeVisible()
    }
  }

  entry(name: string): Locator {
    return this.page
      .getByRole('listitem')
      .filter({ has: this.page.getByText(name, { exact: true }) })
  }

  async openEntry(name: string): Promise<void> {
    await this.entry(name).getByRole('button').first().click()
  }

  /** Picks something from the menu of a file. */
  async action(name: string, what: 'Download' | 'Rename' | 'Delete'): Promise<void> {
    await this.button(`Actions for ${name}`).click()
    await this.page.getByRole('button', { name: new RegExp(` ${what}$`) }).click()
  }

  async upload(name: string, contents: string | Buffer): Promise<void> {
    const file = { name, mimeType: 'application/octet-stream', buffer: Buffer.from(contents) }
    await this.page.setInputFiles('input[type=file]', file)
  }

  /** Opens a file of a folder in the editor. */
  async edit(folder: { path: string }, name: string): Promise<void> {
    await this.browse(folder.path)
    await this.openEntry(name)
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
    await expect(this.savedButton).toBeVisible()
  }
}
