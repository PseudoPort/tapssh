// Cloudflare Worker entry — TapSSH backend.
// Hono app + Durable Object SSHSession ported from spike 008.

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { SSHSession } from './do/ssh-session.js'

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

app.use('/api/*', cors({ origin: '*', allowMethods: ['GET', 'POST', 'OPTIONS'] }))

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

  const body = await c.req.json<{
    host: string
    port: number
    username: string
    password?: string
    privateKey?: string
    passphrase?: string
    graceMs?: number
  }>()
  if (!body?.host || !body?.username || typeof body?.port !== 'number') {
    return c.json({ ok: false, error: 'missing host/port/username' }, 400)
  }
  if (body.port < 1 || body.port > 65535) {
    return c.json({ ok: false, error: 'invalid port' }, 400)
  }
  // Basic hostname guard — block obvious internal targets in case someone
  // tries to use the public worker as a proxy into Cloudflare's own infra.
  if (isBlockedHost(body.host)) {
    return c.json({ ok: false, error: 'host blocked' }, 400)
  }
  const id = c.env.SSH_SESSION.newUniqueId()
  const stub = c.env.SSH_SESSION.get(id)
  const resp = await stub.fetch('https://do/create', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
  const data = await resp.json<any>()
  if (!data?.ok) return c.json(data, resp.status as any)
  return c.json({ ok: true, sessionId: id.toString(), graceMs: data.graceMs })
})

app.get('/ws/session/:id', async (c) => {
  const idParam = c.req.param('id')
  let id
  try {
    id = c.env.SSH_SESSION.idFromString(idParam)
  } catch {
    return c.json({ ok: false, error: 'invalid session id' }, 400)
  }
  const stub = c.env.SSH_SESSION.get(id)
  return stub.fetch('https://do/attach', {
    headers: { Upgrade: c.req.header('Upgrade') || '' },
  })
})

app.get('/api/sessions/:id/state', async (c) => {
  const idParam = c.req.param('id')
  let id
  try {
    id = c.env.SSH_SESSION.idFromString(idParam)
  } catch {
    return c.json({ ok: false, error: 'invalid session id' }, 400)
  }
  const stub = c.env.SSH_SESSION.get(id)
  return stub.fetch('https://do/state')
})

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

  // SPA fallback for non-asset paths (deep links like /settings).
  const indexUrl = new URL('/index.html', url)
  return c.env.ASSETS.fetch(new Request(indexUrl.toString(), c.req.raw))
})

function isBlockedHost(host: string): boolean {
  const lower = host.trim().toLowerCase()
  if (!lower) return true
  if (lower === 'localhost' || lower === '127.0.0.1' || lower === '::1') return true
  // Block 169.254.* (link-local / metadata), 10.* private, 192.168.* private,
  // 172.16-31.*. Targeting these would be a blunt SSRF attempt.
  if (/^169\.254\./.test(lower)) return true
  if (/^10\./.test(lower)) return true
  if (/^192\.168\./.test(lower)) return true
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(lower)) return true
  if (lower.endsWith('.internal') || lower.endsWith('.local')) return true
  return false
}

export default app
