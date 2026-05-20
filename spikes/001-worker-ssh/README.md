# 001: Worker SSH feasibility

## Question

Given Cloudflare Workers + Hono, when TapSSH opens an outbound TCP connection to an SSH server, then the Worker should be able to perform SSH handshake, authenticate, open a PTY shell, and stream terminal I/O.

## Test target

- Host: `203.0.113.42`
- Port: `2248`
- Server: `OpenSSH_9.6p1 Ubuntu-3ubuntu13.16`

## What was built

Worker `tapssh-spike-ssh`, ESM Hono on `wrangler dev`, compatibility flags `nodejs_compat`. Endpoints:

- `GET /api/health` — sanity check
- `GET /api/banner` — raw TCP `connect()` to SSH host, read banner
- `GET /api/raw-probe` — raw TCP write/read sequence to verify bytes flow
- `GET /api/crypto-caps` — Node `crypto` API surface available in Worker
- `GET /api/ssh2-load` — import `ssh2`, instantiate `ssh2.Client`
- `POST /api/ssh/exec` — full SSH connect + exec command, with custom `CFSockAdapter`

## What worked

1. **Outbound TCP from Workers** to arbitrary host:port works via `cloudflare:sockets` `connect()`. SSH banner from `203.0.113.42:2248` retrieved in ~40 ms.
2. **`ssh2` v1.17.0 npm package can be loaded** in Workers ESM bundle with three small patches in `node_modules/ssh2`:
   - `lib/protocol/crypto.js`: replace `require('./crypto/build/Release/sshcrypto.node')` with an obfuscated dynamic require (esbuild does not resolve, runtime falls back to pure JS).
   - `lib/agent.js`: replace `resolve(__dirname, '..', 'util/pagent.exe')` with a dummy string. Pageant is Windows-only, never used.
   - `lib/protocol/crypto.js` `init`: skip `require('./crypto/poly1305.js')`. The Emscripten poly1305 module references `__dirname` and is only needed for `chacha20-poly1305@openssh.com`, which we replace with AES-GCM/CTR.
   - `node_modules/cpu-features/lib/index.js`: stub `getCPUInfo` returning empty object. Original tries to load a `.node` binding.
3. **Adapter from `cloudflare:sockets` to a Node-`net.Socket`-like duplex** built on `EventEmitter`. Key requirements `ssh2` checks for:
   - `stream.writable === true`
   - `stream._readableState.ended === false`
   - `stream._writableState.ended === false`
   - methods: `write(buf, enc, cb)`, `end(buf?, enc?, cb?)`, `destroy()`, `setNoDelay`, `setKeepAlive`, `pause`, `resume`, `connect()` (no-op)
   - events: `connect`, `data`, `end`, `close`, `error`
   - **Buffer reads until a `data` listener attaches**, otherwise the SSH banner emitted before listener registration is dropped and handshake stalls.
4. **SSH handshake completes end-to-end** against the target:
   - Banner exchange: `SSH-2.0-tapssh-probe` ↔ `SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.16`
   - KEX: `ecdh-sha2-nistp256` (server also offered curve25519/sntrup761; ECDH negotiated)
   - Host key: `ssh-ed25519` accepted, signature verified by `ssh2`
   - Cipher negotiated: `aes128-gcm@openssh.com` (both directions)
   - `Outbound: Sending NEWKEYS` and `Inbound: NEWKEYS` exchanged
   - Reaches `Outbound: Sending SERVICE_REQUEST (ssh-userauth)`
5. Worker process never crashed. No Wrangler runtime error during the handshake.

## What didn't work yet

After `NEWKEYS` and `SERVICE_REQUEST (ssh-userauth)`, the inbound packet decryption fails with:

```
client error: No auth tag provided
Outbound: Sending DISCONNECT (11)
```

Cipher negotiated is `aes128-gcm@openssh.com`. `ssh2`'s pure-JS GCM path uses Node `createDecipheriv('aes-128-gcm', ...).setAuthTag(...)`. Workers `nodejs_compat` exposes `createDecipheriv` and `getCiphers()` lists `AES-128-GCM`, but the actual auth-tag handling on first inbound encrypted packet returns `No auth tag provided`. This is a known divergence: Workers' Node crypto polyfill historically does not implement AES-GCM `setAuthTag` the same way Node does, especially for streamed mode where SSH sets the tag after the ciphertext is fed.

Two paths forward, untested in this spike:

- **A.** Force AES-CTR + HMAC-SHA2 (`aes128-ctr` / `aes256-ctr` with `hmac-sha2-256-etm@openssh.com`). CTR mode does not need auth tags, only `createCipheriv`/`createDecipheriv` `update/final` and `createHmac`, which are confirmed available. SSH spec MUST support `aes128-ctr` + `hmac-sha2-256` so this is universally safe. Server's offered list confirms support.
- **B.** Implement AES-GCM via Web Crypto (`crypto.subtle.encrypt({name:'AES-GCM', iv, additionalData}, ...)`) and patch `ssh2`'s `crypto.js` `AESGCMCipher`/`AESGCMDecipher` classes. More work but keeps GCM perf.

## Crypto capabilities observed in Workers

```
diffieHellman: true
generateKeyPairSync: true
createPublicKey: true
sign: true
createCipheriv: true
createHmac: true
createHash: true
getCiphers (subset): AES-128-CBC, AES-192-CBC, AES-256-CBC,
  AES-128-CTR, AES-192-CTR, AES-256-CTR,
  AES-128-GCM, AES-192-GCM, AES-256-GCM,
  3DES, RC4
getHashes (subset): md5, sha1, sha256, sha384, sha512
```

`curve25519Supported` flag in ssh2 evaluates to `true`, but `algorithms.kex` whitelist still rejected `curve25519-sha256` because the `algorithms` config validator is strict before runtime negotiation. Solution: leave `kex` undefined so ssh2 picks default. We did this and ECDH negotiated cleanly.

## Performance

- Banner round-trip from Worker: ~40 ms
- Full handshake to `Sending SERVICE_REQUEST`: ~728 ms (includes `wrangler dev` overhead)
- Bytes read during handshake: 1695, written: 1142

## Verdict: PARTIAL

The "SSH from a Cloudflare Worker without an external bridge" architecture is feasible. Banner, TCP, KEX, host-key signature verification, and packet framing all work with `ssh2` + a small adapter and a handful of `node_modules` patches. The remaining blocker is a single, well-defined cipher-mode incompatibility that has two known fixes.

Therefore: **continue with TapSSH on Cloudflare Workers**. Do not pivot to an external SSH bridge yet.

## Recommendation for the real build

1. **Spike 002 — Cipher pinning (small, fast).** Force `aes128-ctr` + `hmac-sha2-256-etm@openssh.com` from the SSH client side, re-run `POST /api/ssh/exec` against the same host, confirm it gets past `SERVICE_REQUEST` and into `userauth`. Expected: success. If success, MVP can ship with CTR mode and revisit GCM later.
2. **Spike 003 — Userauth + exec end-to-end.** With CTR working, run `password` and `publickey` (RSA + ed25519) authentication against the test server, exec a real command, capture stdout/stderr, get exit code.
3. **Spike 004 — Replace the `ssh2` patches with a fork.** Maintaining patches inside `node_modules/` is throwaway. Fork `ssh2` to `tapssh-ssh2` (or wrap with a tiny shim package) so the Workers-friendly changes survive `npm install`. Do this before phase 1 of the real product.
4. **Spike 005 — Durable Object session host.** Move the SSH client into a Durable Object so the WebSocket from the browser can disconnect/reconnect within a grace period without tearing down the SSH TCP socket.
5. **Spike 006 — AES-GCM via Web Crypto.** Optional perf win. Patch `ssh2/lib/protocol/crypto.js` `AESGCMCipher`/`AESGCMDecipher` to use `crypto.subtle` instead of Node `createCipheriv`. Defer until after MVP.

## Patches applied in this spike (must be re-applied or replaced with a fork)

- `node_modules/ssh2/lib/protocol/crypto.js` — obfuscate native `.node` require, neutralize poly1305 init.
- `node_modules/ssh2/lib/agent.js` — drop `__dirname` reference for Pageant exe path.
- `node_modules/cpu-features/lib/index.js` — replace native binding with stub returning empty CPU info.

## Files

- `src/index.ts` — Hono app with all probe/exec endpoints and `CFSockAdapter`.
- `wrangler.toml` — `nodejs_compat`, `compatibility_date = 2024-09-25`.
- `package.json` — `hono`, `ssh2`, `wrangler`.
