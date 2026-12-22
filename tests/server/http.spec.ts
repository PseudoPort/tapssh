import type { CreateSessionError } from '@tapssh/shared'
import { anyAddress, connect, createSession } from '../support/session'
import { expect, test } from '../support/test'
import { WORKER } from '../support/workers'

test('the app loads, also from a link to one of its screens', async () => {
  for (const path of ['/', '/settings']) {
    const response = await fetch(WORKER + path, { redirect: 'manual' })
    expect(response.status, path).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(await response.text()).toContain('<!doctype html>')
  }
})

test('a missing script is an error, not the start page', async () => {
  // A page from before a deploy asks for scripts that are gone.
  const response = await fetch(`${WORKER}/assets/gone.js`)
  expect(response.status).toBe(404)
  expect(response.headers.get('content-type')).toContain('text/plain')
})

test('other websites cannot use the API', async () => {
  for (const method of ['OPTIONS', 'POST']) {
    const headers = {
      origin: 'https://other.example',
      'access-control-request-method': 'POST',
      ...anyAddress(),
    }
    const response = await fetch(`${WORKER}/api/sessions`, { method, headers })
    expect(response.headers.get('access-control-allow-origin'), method).toBeNull()
  }
})

test.describe('requests that make no sense are refused', () => {
  const login = { host: 'server.example', port: 22, username: 'me', password: 'secret' }
  const bodies: Record<string, unknown> = {
    'no object': null,
    'a list': [],
    'a text': 'x',
    'a host that is a number': { ...login, host: 123 },
    'no host': { ...login, host: undefined },
    'half a port': { ...login, port: 22.5 },
    'a port that is a text': { ...login, port: '22' },
    'port 0': { ...login, port: 0 },
    'port 65536': { ...login, port: 65536 },
    'no port': { ...login, port: null },
    'a username that is a number': { ...login, username: 5 },
    'an empty username': { ...login, username: '' },
  }
  const post = (body?: string) =>
    fetch(`${WORKER}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...anyAddress() },
      body,
    })

  for (const [what, body] of Object.entries(bodies)) {
    test(`a login with ${what}`, async () => {
      const response = await post(JSON.stringify(body))
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ ok: false, error: expect.any(String) })
    })
  }

  test('a login that is not JSON', async () => {
    expect((await post('{bad')).status).toBe(400)
    expect((await post()).status).toBe(400)
  })

  for (const [method, path, status] of [
    ['GET', '/api/nothing', 404],
    ['GET', '/api/sessions', 404],
    ['GET', '/api/sessions/abc/state', 400],
    ['GET', `/api/sessions/${'a'.repeat(64)}/state`, 400],
    ['POST', '/api/sessions/abc/disconnect', 400],
    ['GET', '/ws/session/abc', 400],
  ] as const) {
    test(`${method} ${path.slice(0, 30)}`, async () => {
      const response = await fetch(WORKER + path, { method })
      expect(response.status).toBe(status)
      expect(await response.json()).toMatchObject({ ok: false })
    })
  }
})

test.describe('addresses', () => {
  const blocked = [
    // The computer itself, in many spellings
    ...[
      'localhost',
      'LOCALHOST',
      'localhost.',
      'localhost..',
      'foo.localhost',
      '127.0.0.1',
      '127.0.0.2',
      '127.1',
    ],
    ...[
      '127.0.0.1.',
      '127.0.0.1..',
      '127.1..',
      '0',
      '0..',
      '0.0.0.0',
      '2130706433',
      '2130706433..',
      '017700000001',
    ],
    ...[
      '0x7f000001',
      '0x7f.1',
      '0x7f.1...',
      '[127.1]',
      '１２７.0.0.1',
      '127.1\uff0e\uff0e',
      '::1',
      '[::1]',
      '::',
    ],
    ...[
      '0:0:0:0:0:0:0:1',
      '::127.0.0.1',
      '::ffff:127.0.0.1',
      '[::ffff:127.0.0.1]',
      '[::ffff:7f00:1]',
    ],
    ...['64:ff9b::7f00:1', '2002:7f00:1::'],
    // Private networks, and others that no server on the internet has
    ...[
      '10.0.0.5',
      '10.1..',
      '172.16.0.1',
      '172.31.255.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
    ],
    ...[
      '224.0.0.1',
      '255.255.255.255',
      '64:ff9b::10.0.0.1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fec0::1',
      'ff02::1',
    ],
    ...['foo.internal', 'foo.internal.', 'printer.local', 'printer.local.'],
  ]
  test('in private networks are refused, however they are written', async () => {
    const answers = await Promise.all(blocked.map((host) => createSession({ host, port: 22 })))
    const refused = blocked.filter(
      (_, i) => (answers[i] as CreateSessionError).error === 'host blocked',
    )
    expect(refused).toEqual(blocked)
  })

  const malformed = [
    ...['', ' ', 'a b', 'a/b', 'a\\b', 'a@b', 'a:b', 'a#b', 'a?b', '%31', '[::1', '999.1.1.1'],
    ...['user@server.example', 'http://server.example'],
  ]
  test('that are not addresses are refused', async () => {
    const answers = await Promise.all(malformed.map((host) => createSession({ host, port: 22 })))
    const refused = malformed.filter((_, i) => answers[i]!.httpStatus === 400)
    expect(refused).toEqual(malformed)
  })

  test('may have capitals, and spaces around them', async ({ server }) => {
    for (const host of [' testbox ', 'TESTBOX']) await connect({ host, port: server.port })
  })
})
