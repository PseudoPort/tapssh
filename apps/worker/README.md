# @tapssh/worker

Cloudflare Worker + Durable Object SSH session host.

## Routes

- `GET /api/health` — service ping
- `POST /api/sessions` — create new SSH session, returns `{sessionId, graceMs}`
- `GET /ws/session/:id` — upgrade WebSocket to attached session, with these optional parameters:
  - `view=files` — only wants answers to its own SFTP requests, no terminal output
  - `since=<position>` — has seen the output up to there, and only needs the rest
  - `page=<id>` — replaces the socket that the same page opened before for the same view
- `GET /api/sessions/:id/state` — debug introspection; 410 once the session is gone
- `POST /api/sessions/:id/disconnect` — end a session

Unknown `/api` paths answer 404 as JSON.

`packages/shared/src/index.ts` describes the messages on the WebSocket. It
closes with 1000 when the session ends, with 4000 when the browser is too far
behind with the output, and with 4001 when `page` has connected again. After the
last two the session goes on.

## Durable Object

`SSHSession` holds:
- `ssh2.Client` connection (live, non-hibernated)
- optional PTY shell stream
- lazy SFTP handle
- attached WebSockets set
- 512 KB log of recent terminal output (replayed on reconnect; after a short drop, only what was missed)
- alarm that repeats every 30 seconds while no WS is attached: it keeps the object in memory and ends the session after `graceMs` (2 hours, `SESSION_GRACE_MS`)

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

`wrangler.toml` declares the custom domain `ssh.maswahyu.eu.org`. A deploy ends
running sessions.
