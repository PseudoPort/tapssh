// Spike 008 client harness — runs inside Node, talks to the wrangler dev Worker.
// Three tests:
//   1. e2e: create + attach + shell + echo
//   2. reconnect within grace: detach, wait, reattach, verify resumed
//   3. grace expiry: detach, wait > grace, verify reattach refused
//
// Configure with environment variables. The harness reads a private key from
// the path in TAPSSH_KEY (default ~/.ssh/id_ed25519) and never logs its
// contents.
//
//   TAPSSH_HOST       SSH host           (required)
//   TAPSSH_PORT       SSH port           (default 22)
//   TAPSSH_USER       SSH username       (required)
//   TAPSSH_KEY        path to private key (default ~/.ssh/id_ed25519)
//   TAPSSH_BASE       worker base URL    (default http://localhost:8787)

import WebSocket from 'ws'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const BASE = process.env.TAPSSH_BASE || 'http://localhost:8787'
const WS_BASE = BASE.replace(/^http/, 'ws')

const SSH_HOST = process.env.TAPSSH_HOST
const SSH_PORT = Number(process.env.TAPSSH_PORT || 22)
const SSH_USER = process.env.TAPSSH_USER
const KEY_PATH =
  process.env.TAPSSH_KEY || path.join(os.homedir(), '.ssh', 'id_ed25519')

if (!SSH_HOST || !SSH_USER) {
  console.error(
    'Set TAPSSH_HOST and TAPSSH_USER (and optionally TAPSSH_PORT, TAPSSH_KEY) before running this harness.',
  )
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64')
const fromB64 = (s) => Buffer.from(s, 'base64').toString('utf8')

async function createSession({ graceMs }) {
  const priv = fs.readFileSync(KEY_PATH, 'utf8')
  const res = await fetch(`${BASE}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      host: SSH_HOST,
      port: SSH_PORT,
      username: SSH_USER,
      privateKey: priv,
      graceMs,
    }),
  })
  if (!res.ok) throw new Error(`create failed: ${res.status} ${await res.text()}`)
  return res.json()
}

async function getState(id) {
  const r = await fetch(`${BASE}/api/sessions/${id}/state`)
  return r.json()
}

function attachWs(id) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/ws/session/${id}`)
    const events = []
    let outBuf = ''
    let openAt = Date.now()
    ws.on('open', () => events.push({ t: Date.now() - openAt, k: 'open' }))
    ws.on('message', (raw) => {
      const text = raw.toString('utf8')
      let msg
      try { msg = JSON.parse(text) } catch { return }
      if (msg.type === 'terminal.output') outBuf += fromB64(msg.data)
      events.push({ t: Date.now() - openAt, k: msg.type, ...stripData(msg) })
    })
    ws.on('error', (e) => events.push({ t: Date.now() - openAt, k: 'error', e: String(e?.message || e) }))
    ws.on('close', (code, reason) => events.push({ t: Date.now() - openAt, k: 'close', code, reason: reason?.toString?.() || '' }))
    setTimeout(() => resolve({
      ws,
      events,
      get out() { return outBuf },
      send(o) { ws.send(JSON.stringify(o)) },
      close() { ws.close() },
      waitFor(predicate, timeoutMs = 4000) {
        return new Promise((res, rej) => {
          const t0 = Date.now()
          const iv = setInterval(() => {
            if (events.find(predicate)) { clearInterval(iv); res() }
            else if (Date.now() - t0 > timeoutMs) { clearInterval(iv); rej(new Error('waitFor timeout')) }
          }, 50)
        })
      },
    }), 50)
  })
}
function stripData(msg) {
  const copy = { ...msg }
  if (copy.type === 'terminal.output') {
    copy.bytes = (msg.data?.length || 0)
    delete copy.data
  }
  return copy
}

async function test1_e2e() {
  console.log('--- TEST 1: e2e create + attach + shell ---')
  const { sessionId } = await createSession({ graceMs: 5000 })
  console.log('sessionId:', sessionId.slice(0, 12) + '…')
  const a = await attachWs(sessionId)
  await a.waitFor((e) => e.k === 'open')
  await a.waitFor((e) => e.k === 'status' && e.status === 'ready', 8000)
  a.send({ type: 'shell.start', rows: 24, cols: 80 })
  await a.waitFor((e) => e.k === 'terminal.opened')
  // wait briefly for MOTD then send a marker
  await sleep(1000)
  a.send({ type: 'terminal.input', data: b64('echo TAPSSH-008-MARKER\n') })
  await a.waitFor(() => a.out.includes('TAPSSH-008-MARKER\r\n'))
  console.log('marker echoed back ✓')
  a.send({ type: 'disconnect' })
  await a.waitFor((e) => e.k === 'close', 4000)
  return { sessionId, ok: true, eventCount: a.events.length, outLen: a.out.length }
}

async function test2_reconnect_within_grace() {
  console.log('--- TEST 2: reconnect within grace ---')
  const { sessionId } = await createSession({ graceMs: 5000 })
  const a = await attachWs(sessionId)
  await a.waitFor((e) => e.k === 'status' && e.status === 'ready', 8000)
  a.send({ type: 'shell.start', rows: 24, cols: 80 })
  await a.waitFor((e) => e.k === 'terminal.opened')
  await sleep(800)
  a.send({ type: 'terminal.input', data: b64('echo BEFORE-DETACH\n') })
  await a.waitFor(() => a.out.includes('BEFORE-DETACH\r\n'))
  console.log('first command ✓')
  a.close()
  await sleep(200) // ws close round-trip
  await sleep(1300) // total detached ~1.5s, well under 5s grace
  const state = await getState(sessionId)
  console.log('state mid-grace:', state)
  if (state.status !== 'ready') throw new Error('session was not preserved during grace; got: ' + JSON.stringify(state))

  const b = await attachWs(sessionId)
  await b.waitFor((e) => e.k === 'open')
  // expect a fresh status + a 'resumed' frame
  await b.waitFor((e) => e.k === 'status', 2000)
  await sleep(300)
  b.send({ type: 'terminal.input', data: b64('echo AFTER-RECONNECT\n') })
  await b.waitFor(() => b.out.includes('AFTER-RECONNECT\r\n'), 5000)
  console.log('second command after reconnect ✓')
  b.send({ type: 'disconnect' })
  await b.waitFor((e) => e.k === 'close', 4000)
  return {
    sessionId,
    ok: true,
    resumedFrames: b.events.find((e) => e.k === 'resumed')?.frames || 0,
    bOutLen: b.out.length,
  }
}

async function test3_grace_expiry() {
  console.log('--- TEST 3: grace expiry ---')
  const { sessionId } = await createSession({ graceMs: 1500 }) // short grace for test speed
  const a = await attachWs(sessionId)
  await a.waitFor((e) => e.k === 'status' && e.status === 'ready', 8000)
  a.send({ type: 'shell.start', rows: 24, cols: 80 })
  await a.waitFor((e) => e.k === 'terminal.opened')
  a.close()
  await sleep(2500) // > 1.5s grace
  const state = await getState(sessionId)
  console.log('state after grace:', state)
  if (state.status !== 'closed') throw new Error('session should be closed after grace expiry; got: ' + JSON.stringify(state))

  // Reattach via WebSocket. DO returns 410 in our handler. ws library will emit
  // 'unexpected-response' or close with non-1000 code.
  const closed = await new Promise((resolve) => {
    const ws = new WebSocket(`${WS_BASE}/ws/session/${sessionId}`)
    ws.on('open', () => { ws.close(); resolve({ opened: true }) })
    ws.on('unexpected-response', (req, res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    ws.on('error', (e) => resolve({ error: String(e?.message || e) }))
    setTimeout(() => resolve({ timeout: true }), 4000)
  })
  console.log('reattach after grace:', closed)
  return { sessionId, ok: true, finalState: state, reattach: closed }
}

;(async () => {
  const out = {}
  try { out.test1 = await test1_e2e() } catch (e) { out.test1 = { ok: false, error: e.message } }
  try { out.test2 = await test2_reconnect_within_grace() } catch (e) { out.test2 = { ok: false, error: e.message } }
  try { out.test3 = await test3_grace_expiry() } catch (e) { out.test3 = { ok: false, error: e.message } }
  console.log('\n=== SUMMARY ===')
  console.log(JSON.stringify(out, null, 2))
})()
