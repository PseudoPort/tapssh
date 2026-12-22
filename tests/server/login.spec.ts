import {
  askingServer,
  refusingServer,
  silentServer,
  undecidedServer,
} from '../support/fake-servers'
import { sh } from '../support/machine'
import { attach, connect, newSessionId, sessionState } from '../support/session'
import { freePort } from '../support/sshd'
import { expect, test } from '../support/test'

/** How long something takes, in seconds. */
async function seconds(work: Promise<unknown>): Promise<number> {
  const start = Date.now()
  await work
  return (Date.now() - start) / 1000
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test.describe('keys', () => {
  for (const type of [
    'ed25519',
    'rsa -b 2048',
    'rsa -b 4096',
    'rsa -m PEM',
    'ecdsa -b 256',
    'ecdsa -b 384',
    'ecdsa -b 521',
  ]) {
    test(`${type} works`, async ({ server }) => {
      await connect({ port: server.port, privateKey: server.newKey(type) })
    })
  }

  for (const type of ['ed25519', 'ed25519 -Z aes256-gcm@openssh.com', 'rsa -m PEM']) {
    test(`${type} with a passphrase`, async ({ server }) => {
      const login = { port: server.port, privateKey: server.newKey(type, 'correct horse') }
      await connect({ ...login, passphrase: 'correct horse' })
      await expect(connect(login)).rejects.toThrow(/This key needs its passphrase/)
      await expect(connect({ ...login, passphrase: 'wrong' })).rejects.toThrow(/Wrong passphrase/)
      await expect
        .poll(() => server.connections(), 'a wrong passphrase leaves no connection open')
        .toBe(1)
    })
  }

  test('in a format that does not work explain how to convert them', async ({ server }) => {
    const encrypted = sh('openssl genpkey -algorithm RSA -aes256 -pass pass:secret 2> /dev/null')
    for (const login of [
      { privateKey: server.newKey('rsa -m PKCS8') },
      { privateKey: encrypted, passphrase: 'secret' },
    ]) {
      await expect(connect({ port: server.port, ...login })).rejects.toThrow(
        /PKCS#8.*ssh-keygen -p -f/s,
      )
    }
  })

  test('have to be keys', async ({ server }) => {
    await expect(connect({ port: server.port, privateKey: 'hello' })).rejects.toThrow(
      /refused to connect/,
    )
  })
})

for (const type of ['ed25519', 'ecdsa', 'rsa'] as const) {
  test(`a server with only an ${type} host key`, async ({ startServer }) => {
    const session = await connect(await startServer({ hostKeys: [type] }))
    const { fingerprint } = await session.first('host.fingerprint')
    expect(sh(`ssh-keygen -lf /etc/ssh/ssh_host_${type}_key`)).toContain(fingerprint.openssh)
  })
}

test.describe('passwords', () => {
  test('are refused when they are wrong', async ({ server }) => {
    await expect(connect({ port: server.port, password: 'wrong' })).rejects.toThrow(
      /authentication methods failed/i,
    )
  })

  test('also answer the question of a server that asks for one', async ({ startServer }) => {
    await connect(
      await startServer({
        config: ['PasswordAuthentication no', 'KbdInteractiveAuthentication yes'],
      }),
    )
  })

  for (const question of [
    'Password: ',
    'Password for me@vscode-box:',
    "me@factory's password: ",
    'Passwort: ',
    'Mot de passe : ',
    'Kata sandi: ',
  ]) {
    test(`answer "${question}"`, async ({ listen }) => {
      await connect(await listen(askingServer([question])))
    })
  }

  test('may be followed by a notice', async ({ listen }) => {
    await connect(await listen(askingServer(['Password: '], [])))
  })

  for (const question of [
    'Verification code: ',
    "One-time password (OATH) for `me': ",
    'Passcode or option (1-3): ',
  ]) {
    test(`are not the answer to "${question}"`, async ({ listen }) => {
      const reason = `"${question.trim()}", which TapSSH can't answer`
      await expect(connect(await listen(askingServer(['Password: '], [question])))).rejects.toThrow(
        reason,
      )
    })
  }

  test('that a server keeps asking for are wrong', async ({ listen }) => {
    const server = await listen(askingServer(['Password: '], ['Password: ']))
    await expect(connect(server)).rejects.toThrow(/did not accept this password/)
  })

  test('that have expired are called that', async ({ listen }) => {
    const server = await listen(askingServer(['Password: '], ['New password: ']))
    await expect(connect(server)).rejects.toThrow(/password has expired/)
  })
})

test.describe('the question about the host key', () => {
  test('may take 25 seconds to answer', async ({ server }) => {
    const session = await attach(await newSessionId(server))
    await session.first('host.fingerprint')
    await pause(25_000)
    await session.trustHost()
    await session.ready()
  })

  test('ends the login when its countdown does', async ({ server }) => {
    const session = await attach(await newSessionId(server))
    const { expiresInMs } = await session.first('host.fingerprint')
    const took = await seconds(session.end(40_000))
    expect(Math.abs(took - expiresInMs / 1000)).toBeLessThan(3)
    expect(session.closed!.reason).toMatch(/not confirmed/)
  })

  test('is not asked again when the keys are renewed', async ({ startServer }) => {
    const server = await startServer({ config: ['RekeyLimit 1M', 'LogLevel DEBUG'] })
    const session = await connect(server)
    await session.openShell()
    await session.run('head -c 4000000 /dev/zero | base64 --wrap 1000', 30_000)

    const renewals = server.log.match(/SSH2_MSG_NEWKEYS received/g)!.length - 1
    expect(renewals).toBeGreaterThan(1)
    expect(session.all('host.fingerprint')).toHaveLength(1)
    expect(session.all('status').at(-1)).toMatchObject({ status: 'ready' })
    expect(await session.run('echo still here')).toBe('still here')
  })
})

test.describe('a server that', () => {
  test('says nothing is given up after 15 seconds', async ({ listen }) => {
    const server = await listen(silentServer())
    const took = await seconds(expect(connect(server)).rejects.toThrow(/did not answer/))
    expect(Math.abs(took - 15)).toBeLessThan(3)
  })

  test('never decides about the login is given up after 30 seconds', async ({ listen }) => {
    const server = await listen(undecidedServer())
    const took = await seconds(expect(connect(server)).rejects.toThrow(/too long to log in/))
    expect(Math.abs(took - 30)).toBeLessThan(4)
  })

  test('is not there fails quickly', async () => {
    const port = await freePort()
    expect(await seconds(expect(connect({ port })).rejects.toThrow())).toBeLessThan(5)
  })

  test('hangs up with a long explanation gets all of it shown', async ({ listen }) => {
    const reason =
      'Your IP address has been temporarily blocked because of too many failed login attempts. ' +
      'Please contact support@example.com or wait 30 minutes before trying again — ééé.'
    const session = await attach(await newSessionId(await listen(refusingServer(reason))))
    const closed = await session.end()
    expect(session.status('closed')!.reason).toContain(reason)
    // A WebSocket has no room for more.
    expect(Buffer.byteLength(closed.reason)).toBeLessThanOrEqual(123)
  })
})

test.describe('opening Files during the login', () => {
  test('waits for the login', async ({ server, folder }) => {
    folder.sh('touch file')
    const session = await attach(await newSessionId(server))
    await session.first('host.fingerprint')
    const listed = session.list(folder.path)
    await pause(500)
    await session.trustHost()
    expect(await listed).toEqual(['file'])
    expect(await sessionState(session.id)).toMatchObject({ status: 'ready' })
  })

  test('fails when the login does', async ({ server }) => {
    const session = await attach(await newSessionId({ port: server.port, password: 'wrong' }))
    const listed = expect(session.list('/')).rejects.toThrow()
    await session.trustHost()
    await listed
  })
})
