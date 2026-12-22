// Cloudflare Worker entry — TapSSH backend.
// Hono app + Durable Object SSHSession ported from spike 008.

import { Hono, type Context } from 'hono'
import type { CreateSessionRequest } from '@tapssh/shared'
import { SSHSession, type CreateBody } from './do/ssh-session.js'
import { checkHost } from './lib/host-guard.js'

export { SSHSession }

interface RateLimiter {
  limit(opts: { key: string }): Promise<{ success: boolean }>
}

interface Env {
  SSH_SESSION: DurableObjectNamespace
  ASSETS: { fetch: (req: Request) => Promise<Response> }
  SESSION_CREATE_LIMITER?: RateLimiter
}

const app = new Hono<{ Bindings: Env }>()

/** The session named in the URL, or null when the id is not one of ours. */
function findSession(c: Context<{ Bindings: Env }>): DurableObjectStub | null {
  try {
    return c.env.SSH_SESSION.get(c.env.SSH_SESSION.idFromString(c.req.param('id')!))
  } catch {
    return null
  }
}

app.get('/api/health', (c) =>
  c.json({ ok: true, service: 'tapssh-worker', version: '0.1.0' }),
)

app.post('/api/sessions', async (c) => {
  const ip =
    c.req.header('cf-connecting-ip') ||
    c.req.header('x-forwarded-for') ||
    'unknown'

  const limiter = c.env.SESSION_CREATE_LIMITER
  if (limiter) {
    const decision = await limiter.limit({ key: `create:${ip}` })
    if (!decision.success) {
      return c.json(
        { ok: false, error: 'rate limit exceeded — too many session creates' },
        429,
      )
    }
  }

  const body = await c.req.json<Partial<CreateSessionRequest> | null>().catch(() => null)
  if (!body) return c.json({ ok: false, error: 'invalid JSON' }, 400)
  const { host, port, username } = body
  if (!isText(host) || !isText(username) || typeof port !== 'number') {
    return c.json({ ok: false, error: 'missing host/port/username' }, 400)
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return c.json({ ok: false, error: 'invalid port' }, 400)
  }
  const check = checkHost(host)
  if (!check.ok) return c.json({ ok: false, error: check.error }, 400)

  const { password, privateKey, passphrase } = body
  const create: CreateBody = {
    host,
    address: check.host,
    port,
    username,
    password,
    privateKey,
    passphrase,
  }
  const id = c.env.SSH_SESSION.newUniqueId()
  const resp = await c.env.SSH_SESSION.get(id).fetch('https://do/create', {
    method: 'POST',
    body: JSON.stringify(create),
  })
  const data = await resp.json<any>()
  if (!data?.ok) return c.json(data, resp.status as any)
  return c.json({ ok: true, sessionId: id.toString(), graceMs: data.graceMs })
})

app.get('/ws/session/:id', async (c) => {
  const session = findSession(c)
  if (!session) return c.json({ ok: false, error: 'invalid session id' }, 400)
  return session.fetch('https://do/attach' + new URL(c.req.url).search, {
    headers: { Upgrade: c.req.header('Upgrade') || '' },
  })
})

app.get('/api/sessions/:id/state', async (c) => {
  const session = findSession(c)
  if (!session) return c.json({ ok: false, error: 'invalid session id' }, 400)
  return session.fetch('https://do/state')
})

app.post('/api/sessions/:id/disconnect', async (c) => {
  const session = findSession(c)
  if (!session) return c.json({ ok: false, error: 'invalid session id' }, 400)
  return session.fetch('https://do/disconnect', { method: 'POST' })
})

app.all('/api/*', (c) => c.json({ ok: false, error: 'not found' }, 404))

// Fallthrough: serve static SPA from ASSETS, but don't pretend missing
// /assets/<hash> chunks are HTML. If a hashed asset 404s, return 404 so the
// client knows the build is stale and can hard-reload. Other paths fall back
// to index.html for client-side routing.
app.all('*', async (c) => {
  const url = new URL(c.req.url)
  const assetResp = await c.env.ASSETS.fetch(c.req.raw)
  if (assetResp.status !== 404) return assetResp

  // Hashed asset miss — surface 404, do NOT rewrite to index.html.
  if (url.pathname.startsWith('/assets/')) {
    return new Response('asset not found — stale build', {
      status: 404,
      headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' },
    })
  }

  // SPA fallback for non-asset paths (deep links like /settings). Ask for `/`:
  // the assets binding answers `/index.html` with a redirect.
  return c.env.ASSETS.fetch(new Request(new URL('/', url).toString(), c.req.raw))
})

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

export default app
