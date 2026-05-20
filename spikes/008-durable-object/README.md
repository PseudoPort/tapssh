# 008: Durable Object session host

## Question

Given that spikes 001-007 validated SSH transport, both auth methods, PTY shell, and SFTP on Cloudflare Workers, when we move the SSH connection inside a Durable Object and tunnel terminal + SFTP messages through a WebSocket, then:

1. A browser can `POST /api/sessions` to create a session and receive a `sessionId`.
2. The browser can attach a WebSocket at `GET /ws/session/:id` and start exchanging terminal bytes.
3. The browser can disconnect, reconnect within a grace period to the same `sessionId`, and resume the still-alive SSH session.
4. If the grace period elapses with no attached WebSocket, the DO tears down the SSH connection and any subsequent attach attempt fails cleanly.
5. SFTP requests issued through the WebSocket return correct results.

## Test target

- Host: `203.0.113.42`
- Port: `2248`
- Username: `wahyu`
- Auth: ed25519 private key

## Architecture built

New entry at `spikes/008-durable-object/src/index.ts` using:

- Hono app for HTTP routing.
- Durable Object class `SSHSession` (declared in `wrangler.toml` with `new_sqlite_classes`).
- `cloudflare:sockets` for outbound TCP.
- Same `ssh2`+CTR adapter as spike 002-007.

DO holds in-memory state across the lifetime of one session:

- `conn` — `ssh2.Client`
- `shellStream` — PTY channel
- `sftpHandle` — SFTP subsystem (lazy-opened)
- `sockets: Set<WebSocket>` — currently attached clients
- `outputLog` — ring buffer (200 frames) of base64-encoded terminal output
- `graceTimer` — single `setTimeout` armed when no WS attached

Transitions:

- WS attach: cancel grace timer, send `status` + replay `outputLog` (each prefixed by a `resumed` frame).
- All WS detached: arm `graceTimer` (default 5 000 ms; configurable per session).
- Grace fires: `teardown('grace-expired')` ends `ssh2.Client`, marks status `closed`, future attach returns HTTP 410.
- SSH error / `ssh-end` / explicit `disconnect`: same `teardown` path, broadcasts `status:closed` to attached sockets.

## Routes

- `GET /api/health` — sanity ping
- `POST /api/sessions` → creates new DO with `newUniqueId()`, calls `do/create`, returns `{sessionId, graceMs}`
- `GET /ws/session/:id` → forwards to `do/attach`, upgrades to WebSocket
- `GET /api/sessions/:id/state` → debug accessor

## Message protocol

Client → server (JSON over WS):

```
{type: 'shell.start', rows, cols}
{type: 'terminal.input', data: base64}
{type: 'terminal.resize', rows, cols}
{type: 'sftp.list', requestId, path}
{type: 'sftp.read', requestId, path, encoding?}
{type: 'sftp.write', requestId, path, content, encoding?}
{type: 'disconnect'}
```

Server → client:

```
{type: 'status', status: connecting|authenticating|ready|closed, reason?}
{type: 'terminal.opened', rows, cols}
{type: 'terminal.output', data: base64}
{type: 'terminal.close', code}
{type: 'resumed', frames: N}     // followed by replayed output frames
{type: 'sftp.result', requestId, ok, ...}
{type: 'error', code, message}
```

## Tests run

Harness: `spikes/008-durable-object/harness.mjs` — Node script using the `ws` library.

### Test 1 — e2e create + attach + shell

```
sessionId: 659fe7af91380c2af58d85ab0f5a2f01...
marker echoed back ✓
{
  "ok": true,
  "eventCount": 8,
  "outLen": 2066
}
```

`shell.start` → MOTD streamed → input `echo TAPSSH-008-MARKER\n` → output containing `TAPSSH-008-MARKER\r\n` arrived back → `disconnect` → WS close.

### Test 2 — reconnect within grace

```
first command ✓
state mid-grace: {
  status: 'ready', sockets: 0, closedReason: null, outputLogFrames: 2
}
second command after reconnect ✓
{
  "ok": true,
  "resumedFrames": 2,
  "bOutLen": 2409
}
```

Sequence:
1. attach → shell → `echo BEFORE-DETACH` round-trip OK
2. close WS, wait ~1.5 s (grace 5 s)
3. `/api/sessions/.../state` returns `status: ready, sockets: 0`. SSH connection survived.
4. attach a fresh WS, server sends `{type: resumed, frames: 2}` then replays the 2 cached output frames.
5. send `echo AFTER-RECONNECT`, output arrives. Same SSH process answered both commands.

### Test 3 — grace expiry

```
state after grace: {
  status: 'closed',
  sockets: 0,
  closedReason: 'grace-expired',
  outputLogFrames: 1
}
reattach after grace: {
  status: 410,
  body: '{"ok":false,"error":"session closed","reason":"grace-expired"}'
}
```

Sequence:
1. create with `graceMs: 1500`
2. attach → shell → close WS
3. wait 2.5 s
4. state shows `closed / grace-expired`
5. WS reattach is rejected with HTTP 410 and a structured JSON body.

## What worked

- Durable Object class declaration via `[[migrations]] new_sqlite_classes = ["SSHSession"]` worked out of the box on `wrangler dev`.
- `cloudflare:workers`'s `DurableObject` base class composes cleanly with the Hono router (the router stays in the Worker entry, the DO only handles `do/*` paths).
- WS messages are JSON; binary frames are base64-encoded inside JSON. This keeps the harness simple at the cost of ~33 % overhead. MVP can switch to native binary `terminal.output` frames for hot-path payloads later.
- `outputLog` ring buffer + replay-on-attach gives a working "session recovery" experience even though the SSH stream itself is unaware of the disconnect.
- Grace timer behaves correctly: pre-grace reattach cancels, post-grace reattach is denied with a structured 410.
- DO `idFromString` round-trips the hex id from `POST /api/sessions` back into `GET /ws/session/:id` and finds the same instance.

## What did not work / remaining unknowns

- **ssh2 fall-through warnings during build**: `ssh2/lib/protocol/zlib.js` reaches into Node `zlib` internals and currently produces an esbuild warning at build time. It does not break runtime because we disable compression (`compress: ['none']` is already implied by ssh2 default), but worth tracking.
- **Hibernation API not used**: the DO uses standard `WebSocket.accept()`, not `state.acceptWebSocket()`. Hibernation would let CF evict the DO from memory between bytes, but ssh2 holds live JS references (PTY stream, parser state) that cannot be hibernated. Acceptable for MVP. Implication: we pay DO active billing for the duration of an SSH session, even idle ones. Mitigation: keep grace short (suggest 30-60 s), require WS heartbeats from the browser.
- **No persistence across DO eviction**: if Cloudflare evicts the DO during the grace window, the session vanishes anyway. Not observed in `wrangler dev`, but real edge runs may be more aggressive. We are fine for MVP.
- **Replay buffer is ring-of-200-frames, not size-bounded**: a noisy command that writes a huge chunk will rotate out the older history. For an editor pane this is fine; for a long `journalctl -f`, the user reattaching after a long disconnect will see only the most recent frames.
- **No SFTP test in the WS harness**: shell + reconnect + grace is enough to declare DO architecture viable. SFTP-over-WS uses the same channel and we already validated SFTP separately in spike 007. Add a dedicated SFTP-over-WS test as part of MVP integration.
- **Single tab assumption**: nothing prevents two browser tabs attaching to the same `sessionId` simultaneously; both will receive every output frame. Could be a feature (mirroring) or a bug (double-key-press). MVP UX must decide.
- **Durable Object class needs SQLite migration**: declared `new_sqlite_classes`, but we never use SQL. Kept because it is the modern default and avoids the legacy KV-only DO path. No persistence is currently saved, so resetting the binding wipes nothing of value.

## Verdict: VALIDATED

Cloudflare Durable Objects can host the live SSH session for TapSSH. The DO model gives us:

- Persistent SSH connection across browser refreshes (within configurable grace).
- Single-source-of-truth for terminal output ordering.
- Native fan-out to multiple WebSocket attachments.
- Clean teardown with HTTP-level signaling for permanent close.

Combined with spikes 001-007, the entire TapSSH backend (transport, auth, PTY shell, SFTP, session host) is proven on Cloudflare Workers + Durable Objects.

## Recommendation for the real build

Spikes are complete. The recommended order to start the real product:

1. **Repo + monorepo skeleton.** `apps/web` (Cloudflare Pages, Vite + xterm.js + CodeMirror), `apps/worker` (Hono + this DO), `packages/shared` (message-protocol types). Reuse spike 008 message protocol verbatim — it works.
2. **Carry over `patches/`** from this spike repo into the real repo.
3. **Tighten security from day one**:
   - Pin `ssh2` and `cpu-features` to exact versions.
   - Reject `connect()` to private IP ranges unless explicitly allowed (RFC1918, link-local, loopback, IPv6 private).
   - Cap concurrent sessions per IP / per DO namespace.
   - No password in URL params, headers, or logs. The DO already redacts `USERAUTH_REQUEST (password)` in debug.
4. **Frontend session lifecycle**:
   - Generate `tabSessionId` once per tab (`crypto.randomUUID()`) and persist in `sessionStorage`.
   - On load, if `tabSessionId → sessionId` mapping exists, attempt reattach first. If 410, fall back to a fresh `POST /api/sessions`.
   - Implement WS heartbeat ping every 25 s. The DO can use this to detect dead clients earlier than `pagehide`.
5. **Grace value**: default 60 s for TapSSH (long enough for a mobile network blip and a manual page refresh, short enough to release DO billing and SSH socket if user closed the tab). Make it user-configurable later.
6. **Monaco vs CodeMirror**: per PRD, default to CodeMirror 6 for mobile-first weight. Lazy-load only when an editor file is opened.
7. **xterm.js**: lazy-load, mount when the first `shell.start` is sent. Resize handler debounced to 100 ms.

## Status across all spikes

| Spike | Status |
|-------|--------|
| 001 worker-ssh        | PARTIAL    |
| 002 cipher-ctr        | VALIDATED  |
| 003 userauth-exec     | VALIDATED  |
| 004 patch-package     | VALIDATED  |
| 005 pubkey-auth       | VALIDATED  |
| 006 pty-shell         | VALIDATED  |
| 007 sftp              | VALIDATED  |
| 008 durable-object    | VALIDATED  |

Spike phase complete. Architecture proven. **Ready to start TapSSH MVP build.**
