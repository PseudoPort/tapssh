# @tapssh/worker

Cloudflare Worker + Durable Object SSH session host.

## Routes

- `GET /api/health` — service ping
- `POST /api/sessions` — create new SSH session, returns `{sessionId, graceMs}`
- `GET /ws/session/:id` — upgrade WebSocket to attached session
- `GET /api/sessions/:id/state` — debug introspection

## Durable Object

`SSHSession` holds:
- `ssh2.Client` connection (live, non-hibernated)
- optional PTY shell stream
- lazy SFTP handle
- attached WebSockets set
- ring buffer of recent terminal output frames (replayed on reconnect)
- grace timer that tears down SSH if no WS attaches within `graceMs`

Algorithm policy (proven on Workers via spike 002):

- ciphers: `aes128-ctr`, `aes192-ctr`, `aes256-ctr`
- macs: `hmac-sha2-256-etm@openssh.com`, `hmac-sha2-512-etm@openssh.com`, plus non-ETM SHA-2 fallbacks
- AES-GCM and chacha20-poly1305 are intentionally avoided

## Patches required

`ssh2` and `cpu-features` are patched at the workspace root via `patch-package`.
The patches survive `npm install`, applied automatically by the workspace
`postinstall` hook.

## Dev

```bash
npm -w @tapssh/worker run dev    # http://localhost:8787
```

## Deploy

```bash
npm -w @tapssh/worker run deploy
```

The route is configured outside this `wrangler.toml` (zone block commented out).
Real `ssh.maswahyu.biz.id` mapping happens via the Cloudflare dashboard or a
follow-up wrangler config once the production deploy is approved.
