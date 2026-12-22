import { randomUUID } from 'node:crypto'
import { isRunning } from '../support/machine'
import { attach, connect, sessionState } from '../support/session'
import { expect, test } from '../support/test'
import { SHORT_LIVED_WORKER } from '../support/workers'

test('a session goes on without a browser and keeps its output', async ({ server }) => {
  // Cloudflare evicts an object without events after 70 to 140 seconds, and
  // `wrangler dev` does the same.
  const seconds = 170
  test.setTimeout((seconds + 60) * 1000)
  const session = await connect(server)
  await session.openShell()
  session.type('for i in $(seq 1000); do echo tick-$i; sleep 1; done\n')
  await session.printed('tick-2')
  session.detach()
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000))

  const page = await attach(session.id, `?since=${session.position}`)
  await page.first('terminal.live')
  const ticks = [...page.output.matchAll(/tick-(\d+)\r/g)].map((match) => Number(match[1]))
  expect(ticks.length).toBeGreaterThan(seconds * 0.9)
  expect(ticks).toEqual(ticks.map((_, i) => ticks[0]! + i))
})

test('a session that nobody comes back to ends by itself', async ({ server }) => {
  test.setTimeout(100_000)
  const program = `program-${randomUUID()}`
  const session = await connect(server, '', SHORT_LIVED_WORKER)
  await session.openShell()
  await session.run(`(exec -a ${program} sleep 1000) &`)
  await expect.poll(() => isRunning(program)).toBe(true)
  session.detach()

  await expect.poll(() => isRunning(program), { timeout: 80_000 }).toBe(false)
  expect(await sessionState(session.id, SHORT_LIVED_WORKER)).toMatchObject({
    httpStatus: 410,
    closedReason: 'grace-expired',
  })
  await expect(attach(session.id, '', SHORT_LIVED_WORKER)).rejects.toThrow()
})
