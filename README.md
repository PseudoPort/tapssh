# TapSSH

SSH and SFTP from your phone, in a browser. No native app, no plugin, no relay running on someone else's box. One Cloudflare Worker, your data in IndexedDB.

Live: **[ssh.maswahyu.biz.id](https://ssh.maswahyu.biz.id)**

## What it does

Type a host, port, username, and a password or key. The site opens an SSH session, gives you a real terminal (xterm.js) and an SFTP file browser with an inline text editor. Pinch to zoom, swipe through directories, edit a config and save atomically with `posix-rename@openssh.com`. Close the tab — the session keeps running on the worker for 24 hours so you can reattach from another device or after a network drop, and the worker replays the buffered output when you do.

The pieces that usually need a server — credentials, host fingerprints, recent connections, preferences — live in the browser via IndexedDB. Nothing about your servers is stored centrally.

## Why I built it

I run a small fleet of VPSes for Qawwa Tech and I was tired of carrying a laptop just to fix something at a coffee shop, or rooting around for a Termux app on a phone that wasn't mine. A web client that's mobile-first, deploys to one Cloudflare Worker, and treats my phone as the source of truth for credentials felt like the right shape.

It's also a stress test for how far you can push `ssh2` inside a Cloudflare Worker — the answer turned out to be "pretty far, with a few patches".

## Stack

- **Edge:** Cloudflare Worker (Hono) + Durable Object per session, sqlite-backed
- **Static assets:** the same Worker serves the SPA — single deploy, single domain
- **Web:** Vite, React 19, Tailwind v4, xterm.js, CodeMirror 6
- **SSH:** `ssh2` patched for the Workers runtime (TCP via `cloudflare:sockets`, AES-CTR + HMAC-SHA2-ETM only)
- **Storage:** IndexedDB (Dexie) on the device — server profiles, history, known hosts, preferences

## Repo layout

```
apps/
  web/         Vite + React + xterm.js + CodeMirror
  worker/      Cloudflare Worker + Durable Object SSHSession
packages/
  shared/      WebSocket protocol + IndexedDB models
patches/       patch-package patches for ssh2 / cpu-features
spikes/        Historical feasibility spikes (001-008), kept for reference
```

## Local dev

```bash
npm install                 # postinstall applies the ssh2 patches
npm run dev:worker          # http://localhost:8787
npm run dev:web             # http://localhost:5173 — proxies /api and /ws
```

Open `localhost:5173`, fill the connect form. The flow:

1. `POST /api/sessions` spawns a Durable Object that opens the SSH connection
2. `WS /ws/session/:id` attaches the browser to that session
3. The host fingerprint is broadcast — auto-trusted if it matches a stored known host, prompted otherwise
4. `shell.start` opens a PTY shell, output streams via xterm

## Build & deploy

```bash
npm run typecheck           # shared + worker + web
npm run build               # builds shared + web (writes apps/web/dist)
npm run deploy              # build + wrangler deploy to Cloudflare
```

`apps/worker/wrangler.toml` declares everything the Worker needs: the custom domain, the assets binding, the Durable Object class, the rate limiter, and observability. There is no separate Pages project.

## What's in the box (1.0)

- Connect form with recent-server list (IndexedDB)
- Terminal: xterm.js, helper bar for keys phones don't have, pinch-zoom, reconnect-on-refresh, host fingerprint dialog
- Files: SFTP browser, inline CodeMirror editor, atomic save via OpenSSH `posix-rename` extension
- Settings: erase local data, manage trusted hosts
- Mobile keyboard layout: bottom nav hides while the keyboard is up so the helper bar sits directly above it
- Manual reconnect when the WebSocket drops — the SSH session itself stays alive on the worker for 24 hours
- SSRF guard on `POST /api/sessions` for `localhost`, link-local, RFC 1918, `*.internal`, `*.local`
- Rate limit: 30 session creates per IP per minute

## Known limitations

- Password and private-key auth only. No agent forwarding, no jump hosts. Not planned for 1.x.
- Cipher suite is restricted to AES-CTR + HMAC-SHA2-ETM. Workers crypto can't do AES-GCM or chacha20-poly1305 the way `ssh2` expects, so they're explicitly disabled.
- One session per Durable Object. Multiplexing would need a different design.
- File browser caps preview at 256 KB. Bigger files: open in the terminal with your editor of choice.

## Spike trail

Eight feasibility spikes preceded the MVP. Each one lives in its own folder under `spikes/` with a README and the logs that proved (or didn't prove) the next decision.

| Spike | Result |
|-------|--------|
| 001 worker-ssh | Partial — TCP, banner, KEX through NEWKEYS |
| 002 cipher-ctr | Validated — AES-CTR + HMAC-SHA2-ETM transport works |
| 003 userauth-exec | Validated — password auth + exec end-to-end |
| 004 patch-package | Validated — patches survive clean install |
| 005 pubkey-auth | Validated — ed25519 publickey auth |
| 006 pty-shell | Validated — PTY shell + window-change resize |
| 007 sftp | Validated — list/read/write up to 200 KB |
| 008 durable-object | Validated — DO + WebSocket + grace reconnect |

## License

MIT.

## About

Built by Wahyu Widagdo Purnomo, AVP Solution Engineer and founder of Qawwa Technology Indonesia. Day-to-day work involves agentic AI and automation for SMEs in Southeast Asia.

- Personal: [maswahyu.eu.org](https://maswahyu.eu.org)
- Blog: [maswahyu.biz.id](https://maswahyu.biz.id)
- LinkedIn: [linkedin.com/in/wahyu-widagdo-purnomo](https://www.linkedin.com/in/wahyu-widagdo-purnomo)
- GitHub: [@PseudoPort](https://github.com/PseudoPort)
