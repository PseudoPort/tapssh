# TapSSH

SSH and SFTP from your phone, in a browser. No native app, no plugin, no relay running on someone else's box. One Cloudflare Worker, your data in IndexedDB.

Live: **[ssh.maswahyu.eu.org](https://ssh.maswahyu.eu.org)**

## What it does

Type a host, port, username, and a password or key. The site opens an SSH session, gives you a real terminal (xterm.js) and an SFTP file browser with an inline text editor. Pinch to zoom, browse directories, edit a config and save it safely: a temporary file is swapped in with `posix-rename@openssh.com`, keeping permissions and owner. Close the tab — the session keeps running on the worker for 2 hours, and the Connect screen of the same browser lets you resume or end it. Reattaching after a refresh or a network drop works too, and the worker replays the recent output when you do. On a borrowed device, use Disconnect at the top of the Terminal screen, because a session that is still running can be resumed from that browser. A deploy of the worker ends running sessions.

The pieces that usually need a server — host fingerprints, recent connections — live in the browser via IndexedDB. Passwords and keys are not stored at all: the form keeps them in memory until the login succeeds, and the worker only uses them to log in. Nothing about your servers is stored centrally.

## Why I built it

I run a small fleet of VPSes for Qawwa Tech and I was tired of carrying a laptop just to fix something at a coffee shop, or rooting around for a Termux app on a phone that wasn't mine. A web client that's mobile-first, deploys to one Cloudflare Worker, and treats my phone as the source of truth for credentials felt like the right shape.

It's also a stress test for how far you can push `ssh2` inside a Cloudflare Worker — the answer turned out to be "pretty far, with a few patches".

## Stack

- **Edge:** Cloudflare Worker (Hono) + Durable Object per session, sqlite-backed
- **Static assets:** the same Worker serves the SPA — single deploy, single domain
- **Web:** Vite, React 19, Tailwind v4, xterm.js, CodeMirror 6
- **SSH:** `ssh2` patched for the Workers runtime (TCP via `cloudflare:sockets`, AES-CTR + HMAC-SHA2 only)
- **Storage:** all on the device — recent servers, login history and trusted host keys in IndexedDB (Dexie); ids of running sessions and text sizes in localStorage; unsaved edits in sessionStorage, so they survive a refresh but not closing the tab

## Repo layout

```
apps/
  web/         Vite + React + xterm.js + CodeMirror
  worker/      Cloudflare Worker + Durable Object SSHSession
packages/
  shared/      WebSocket protocol + IndexedDB models
patches/       patch-package patches for ssh2 / cpu-features
tests/         Tests of the worker and the app against a real SSH server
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

## Tests

```bash
npm test                    # needs Docker, takes about 5 minutes
```

They drive the app in a browser and log in to a real OpenSSH server, all inside a container. GitHub runs them on every pull request. See [tests/README.md](tests/README.md).

## Build & deploy

```bash
npm run typecheck           # shared + worker + web + tests
npm run build               # builds web (writes apps/web/dist)
npm run deploy              # build + wrangler deploy to Cloudflare
```

`apps/worker/wrangler.toml` declares everything the Worker needs: the custom domain, the assets binding, the Durable Object class, the rate limiter, and observability. There is no separate Pages project.

## What's in the box (1.0)

- Connect form with recent-server list (IndexedDB)
- Terminal: xterm.js, helper bar for keys phones don't have, pinch-zoom, reconnect-on-refresh, resume or end running sessions, host fingerprint dialog
- Files: SFTP browser, inline CodeMirror editor, safe save that keeps permissions and owner (see limitations), uploads that ask before replacing a file
- Settings: text size, erase local data, manage trusted hosts
- Mobile keyboard layout: bottom nav hides while the keyboard is up so the helper bar sits directly above it
- Reconnect with a tap when the WebSocket drops, or by itself when you come back to the page — the SSH session itself stays alive on the worker for 2 hours
- SSRF guard on `POST /api/sessions` for `localhost`, link-local, RFC 1918, `*.internal`, `*.local`, including other spellings (decimal, hex and octal IPv4, a trailing dot, IPv6 loopback, private and mapped forms)
- Rate limit: 30 session creates per IP per minute

## Known limitations

- Password, keyboard-interactive (a password question only, no one-time codes) and private keys, with or without a passphrase. Convert PKCS#8 keys (`BEGIN PRIVATE KEY`) first with `ssh-keygen -p -f <key>`. No agent forwarding, no jump hosts. Not planned for 1.x.
- Cipher suite is restricted to AES-CTR + HMAC-SHA2 (ETM preferred). Workers crypto can't do AES-GCM or chacha20-poly1305 the way `ssh2` expects, so they're explicitly disabled.
- One session per Durable Object. Multiplexing would need a different design.
- The editor opens UTF-8 text up to 256 KB, keeping line endings and any byte order mark. Other encodings open read-only. Bigger files: open in the terminal with your editor of choice.
- Uploads are limited to 8 MB.
- If the folder is read-only, or permissions or owner can't be copied, saving writes into the original file directly. Without `posix-rename@openssh.com`, the swap goes through a backup name. Links are followed. SFTP can't show ACLs, SELinux labels or hard links, so a swap loses them.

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
