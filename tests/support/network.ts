// The network between the browser and the worker. A test can slow it down, make
// it go silent or take it away, as it happens to a phone.

import net from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

interface Connection {
  sockets: net.Socket[]
  /** What has yet to arrive in a connection that went silent. */
  held: (() => void)[] | null
}

export class Network {
  /** How late everything arrives, in milliseconds. */
  latency = 0
  /** Bits per second in each direction, or 0 for no limit. */
  rate = 0

  private available = true
  private breaksOff = false
  private readonly connections = new Set<Connection>()
  private readonly server = net.createServer({ allowHalfOpen: true }, (browser) =>
    this.connect(browser),
  )

  private constructor(private readonly target: URL) {}

  static async start(target: string): Promise<Network> {
    const network = new Network(new URL(target))
    await new Promise<void>((ready) => network.server.listen(0, '127.0.0.1', ready))
    return network
  }

  /** Where the browser finds the app. */
  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as net.AddressInfo).port}`
  }

  /** Breaks all connections. New ones work. */
  cut(): void {
    for (const { sockets } of this.connections) for (const socket of sockets) socket.destroy()
    this.connections.clear()
  }

  /** Breaks all connections. New ones don't work until `comeBack`. */
  goAway(): void {
    this.available = false
    this.cut()
  }

  comeBack(): void {
    this.available = true
  }

  /** The worker's next answer ends after its headers, as if the connection broke right there. */
  breakOff(): void {
    this.breaksOff = true
  }

  /** Makes the connections of this moment go silent, without closing them. */
  freeze(): void {
    for (const connection of this.connections) connection.held ??= []
  }

  /** Delivers everything that got stuck in them. */
  thaw(): void {
    for (const connection of this.connections) {
      const held = connection.held ?? []
      connection.held = null
      for (const deliver of held) deliver()
    }
  }

  stop(): void {
    this.cut()
    this.server.close()
  }

  private connect(browser: net.Socket): void {
    if (!this.available) return void browser.destroy()
    const worker = net.connect({
      port: Number(this.target.port),
      host: this.target.hostname,
      allowHalfOpen: true,
    })
    const connection: Connection = { sockets: [browser, worker], held: null }
    this.connections.add(connection)
    this.forward(connection, browser, worker)
    this.forward(connection, worker, browser)
  }

  private forward(connection: Connection, from: net.Socket, to: net.Socket): void {
    let queue = Promise.resolve()
    const deliver = (action: () => void) =>
      connection.held ? connection.held.push(action) : action()

    from.on('data', (data) => {
      const head = data.subarray(0, data.indexOf('\r\n\r\n') + 4)
      const last = this.breaksOff && /^HTTP.*^content-type: application\/json/ims.test(`${head}`)
      if (last) {
        this.breaksOff = false
        data = head
      }
      const arrival = Date.now() + this.latency
      const { rate } = this
      if (rate) from.pause()
      queue = queue.then(async () => {
        await sleep(Math.max(0, arrival - Date.now()))
        if (rate) {
          await sleep((data.length * 8 * 1000) / rate)
          from.resume()
        }
        deliver(() => to.writable && (last ? to.end(data) : to.write(data)))
      })
    })
    from.on('end', () => queue.then(() => deliver(() => to.end())))
    from.on('error', () => {})
    from.on('close', () => queue.then(() => deliver(() => to.destroy())))
  }
}
