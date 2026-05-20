# 003: Userauth + exec end-to-end

## Question

Given the spike-002 cipher policy on Cloudflare Workers, when we connect to the test host with a valid password, then `ssh2.Client` should reach `ready`, run `whoami; id; uname -a; pwd` via `exec`, and return stdout, stderr, and exit code through the Hono response.

## Test target

- Host: `203.0.113.42`
- Port: `2248`
- Username: `wahyu`
- Server: `OpenSSH_9.6p1 Ubuntu-3ubuntu13.16`

## Secret handling

- Password lives in `~/secret.txt` and is **never** read into the chat transcript.
- The harness reads the file with Python, posts the credential to the local Worker over `localhost:8787`, redacts any echo of the password from the response before printing.
- Worker debug log was patched to replace `Outbound: Sending USERAUTH_REQUEST (password)` lines with a `[redacted]` marker so the password packet hex never lands in logs.
- Spike was run only against `localhost`. No remote logging.

## Evidence

Harness output (sanitized):

```json
{
  "ok": true,
  "elapsedMs": 882,
  "handshake": {
    "kex": "ecdh-sha2-nistp256",
    "cs": "aes128-ctr",
    "sc": "aes128-ctr"
  },
  "exitCode": 0,
  "stdout": "wahyu\nuid=1000(user) gid=1000(user) groups=1000(user),27(sudo),100(users),988(docker)\nLinux example-vps 6.8.0-111-generic #111-Ubuntu SMP PREEMPT_DYNAMIC Sat Apr 11 23:16:02 UTC 2026 x86_64 x86_64 x86_64 GNU/Linux\n/home/user\n",
  "stderr": "",
  "sockStats": {
    "bytesRead": 3995,
    "readCount": 15,
    "bytesWritten": 2054,
    "writeCount": 28
  }
}
```

Key log tail:

```txt
Inbound: Received SERVICE_ACCEPT (ssh-userauth)
Outbound: Sending USERAUTH_REQUEST (none)
Inbound: Received USERAUTH_FAILURE (publickey,password)
Outbound: Sending USERAUTH_REQUEST (password) [redacted]
Inbound: Received USERAUTH_SUCCESS
ready
Outbound: Sending CHANNEL_OPEN (r:0, session)
Inbound: CHANNEL_OPEN_CONFIRMATION (r:0, s:0)
Outbound: Sending CHANNEL_REQUEST (r:0, exec: whoami; id; uname -a; pwd)
Inbound: REQUEST_SUCCESS
Inbound: CHANNEL_DATA (r:0, 6)
Inbound: CHANNEL_DATA (r:0, 83)
Inbound: CHANNEL_DATA (r:0, 127)
Inbound: CHANNEL_DATA (r:0, 12)
Inbound: CHANNEL_EOF (r:0)
Inbound: CHANNEL_REQUEST (r:0, exit-status: 0)
Inbound: CHANNEL_CLOSE (r:0)
stream close code=0 signal=undefined
```

## What worked

- `USERAUTH_REQUEST (password)` accepted by the server: `Inbound: Received USERAUTH_SUCCESS`.
- `ready` event fired on `ssh2.Client` for the first time on Workers.
- Channel session opened, `exec` request accepted.
- `CHANNEL_DATA` frames arrived and decoded correctly through CTR + HMAC-SHA2-ETM.
- stdout from the remote shell exactly matches expected `whoami / id / uname -a / pwd` for user `wahyu` on `example-vps`.
- `exit-status: 0` propagated to the harness as `exitCode: 0`.
- Total round trip including handshake + auth + exec: 882 ms.

## What did not work / remaining unknowns

- Private-key auth not yet tested. MVP requires private key, especially OpenSSH ed25519 and RSA.
- PTY shell not tested. Spike used `exec`, not interactive shell. Required for terminal UX.
- Terminal resize not tested.
- SFTP not tested.
- Reconnect to a long-lived session not tested.
- AES-GCM still incompatible. Algorithm policy stays AES-CTR + HMAC-SHA2-ETM.

## Verdict: VALIDATED

Cloudflare Workers can host the full SSH client path end-to-end:

1. TCP socket
2. Banner exchange
3. KEX (ECDH P-256)
4. NEWKEYS (CTR + HMAC-SHA2-ETM)
5. `ssh-userauth` with password
6. Channel open + `exec` + stdout + exit code

This is sufficient signal that TapSSH MVP terminal feature is buildable purely on Cloudflare Workers + Durable Objects. No external SSH bridge required.

## Recommendation for the real build

1. **Spike 004 — Fork or patch-package `ssh2`** so the Workers compatibility patches survive `npm install`. Patches needed:
   - native `.node` require obfuscation in `protocol/crypto.js`
   - `__dirname` removal in `agent.js`
   - poly1305 init no-op
   - cpu-features stub
   Recommended approach: `patch-package` with `postinstall` rather than maintaining a fork, because the diff is small and version-tracking-friendly.
2. **Spike 005 — Private-key auth.** Test `ssh2` `privateKey` config with an ed25519 key and an RSA key. Confirm `parseKey` works in Workers (it pulls `bcrypt-pbkdf` and `asn1`, both pure JS).
3. **Spike 006 — PTY shell + resize.** Use `ssh2.Client.shell({ rows, cols })` and feed input/output through a WebSocket. Verify backspace, arrow keys, and resize.
4. **Spike 007 — SFTP list/read/write.** Open SFTP, list home dir, read a small text file, write it back, ensure no GCM dependency leaks.
5. **Spike 008 — Durable Object session host.** Move connection ownership into a DO so the WebSocket from the browser can disconnect/reconnect within a grace period without tearing down SSH.
6. After 008 passes, **start the real TapSSH project** (Pages + Workers monorepo).

## Next concrete step suggested

Run spike 004 (`patch-package`) before any further dev. Without it, every fresh `npm install` resets the patches and breaks the Worker.
