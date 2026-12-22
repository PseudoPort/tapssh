import { test as base, expect } from '@playwright/test'
import { App } from './app'
import { Folder } from './machine'
import { Network } from './network'
import { anyAddress } from './session'
import { Sshd, type SshdOptions } from './sshd'
import { WORKER } from './workers'

export { expect }

interface Fixtures {
  /** An empty folder on the server. */
  folder: Folder
  /** The SSH server that the test logs in to. */
  server: Sshd
  /** Starts another one, set up differently. */
  startServer: (options: SshdOptions) => Promise<Sshd>
  /** Starts one of the fake servers and returns where to find it. */
  listen: (server: Listener) => Promise<{ port: number }>
  /** What the browser goes through to reach the worker. */
  network: Network
  /** The web app, opened in a browser. */
  app: App
}

interface Listener {
  listen(port: number, host: string, ready: () => void): void
  address(): unknown
  close(): void
}

export const test = base.extend<Fixtures>({
  folder: async ({}, use) => {
    const folder = new Folder()
    await use(folder)
    folder.remove()
  },

  server: async ({ startServer }, use) => {
    await use(await startServer({}))
  },

  startServer: async ({}, use) => {
    const servers: Sshd[] = []
    await use(async (options) => {
      const server = await Sshd.start(options)
      servers.push(server)
      return server
    })
    for (const server of servers) server.stop()
  },

  listen: async ({}, use) => {
    const servers: Listener[] = []
    await use(async (server) => {
      servers.push(server)
      await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
      return server.address() as { port: number }
    })
    for (const server of servers) server.close()
  },

  network: async ({}, use) => {
    const network = await Network.start(WORKER)
    await use(network)
    network.stop()
  },

  extraHTTPHeaders: async ({}, use) => use(anyAddress()),

  app: async ({ page, network }, use) => {
    const app = new App(page)
    await app.open(network.url)
    await use(app)
    expect(app.scriptErrors).toEqual([])
  },
})
