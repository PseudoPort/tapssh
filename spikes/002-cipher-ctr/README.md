# 002: Cipher pinning to AES-CTR + HMAC-SHA2-ETM

## Question

Given the spike-001 finding that AES-GCM decrypt fails on Workers with `No auth tag provided` after NEWKEYS, when we pin the cipher list to `aes128-ctr` / `aes256-ctr` and the MAC list to `hmac-sha2-256-etm@openssh.com` / `hmac-sha2-512-etm@openssh.com`, then SSH should reach `ssh-userauth`, accept or reject credentials with a real SSH authentication result, and not stall on cipher-mode incompatibility.

## Test target

- Host: `203.0.113.42`
- Port: `2248`
- Server: `OpenSSH_9.6p1 Ubuntu-3ubuntu13.16`

## Change applied

In `POST /api/ssh/exec`, pinned algorithms to:

```ts
algorithms: {
  cipher: ['aes128-ctr', 'aes192-ctr', 'aes256-ctr'],
  hmac: [
    'hmac-sha2-256-etm@openssh.com',
    'hmac-sha2-512-etm@openssh.com',
    'hmac-sha2-256',
    'hmac-sha2-512',
  ],
}
```

This avoids AES-GCM auth-tag handling in Workers' Node crypto compatibility layer.

## Evidence

Test command used an intentionally wrong username/password:

```bash
curl -sS -m 25 -X POST http://localhost:8787/api/ssh/exec \
  -H 'content-type: application/json' \
  --data-raw '{"username":"tapssh-spike-probe","password":"definitely-not-the-password"}'
```

Key log lines:

```txt
Handshake: C->S Cipher: aes128-ctr
Handshake: S->C cipher: aes128-ctr
Handshake: C->S MAC: hmac-sha2-256-etm@openssh.com
Handshake: S->C MAC: hmac-sha2-256-etm@openssh.com
Outbound: Sending KEXECDH_INIT
Received DH Reply
Outbound: Sending NEWKEYS
Inbound: NEWKEYS
Verified signature
Handshake completed
handshake ok
Outbound: Sending SERVICE_REQUEST (ssh-userauth)
Inbound: Received EXT_INFO
Inbound: Received SERVICE_ACCEPT (ssh-userauth)
Outbound: Sending USERAUTH_REQUEST (none)
Inbound: Received USERAUTH_FAILURE (publickey,password)
Client: none auth failed
Outbound: Sending USERAUTH_REQUEST (password)
Inbound: Received USERAUTH_FAILURE (publickey,password)
Client: password auth failed
client error: All configured authentication methods failed
```

This is the desired result for wrong credentials. The important part is that the connection reaches real SSH userauth and receives real SSH auth failure messages from the server.

Observed metrics:

```json
{
  "elapsedMs": 2291,
  "handshake": {
    "kex": "ecdh-sha2-nistp256",
    "cs": "aes128-ctr",
    "sc": "aes128-ctr"
  },
  "sockStats": {
    "bytesRead": 1915,
    "readCount": 6,
    "bytesWritten": 1238,
    "writeCount": 16
  },
  "error": "All configured authentication methods failed",
  "level": "client-authentication"
}
```

## What worked

- AES-GCM blocker from spike 001 disappeared.
- AES-CTR encrypt/decrypt works in Workers via `nodejs_compat` `createCipheriv` / `createDecipheriv`.
- HMAC-SHA2-ETM works via `createHmac`.
- Full SSH transport layer is now validated through `SERVICE_ACCEPT (ssh-userauth)`.
- Password auth request was sent and rejected normally by the server.
- The failure is now a correct authentication failure, not a runtime/crypto/protocol failure.

## What did not work / remaining unknowns

- We did not test valid credentials, so `ready`, `exec`, shell, and SFTP are not yet validated.
- We did not test private-key auth yet. MVP requires private key, so this is a mandatory next spike.
- Current `ssh2` compatibility changes are still patching `node_modules`; they need to become a fork or patch package before real development.
- AES-GCM remains incompatible unless patched to Web Crypto or avoided.

## Verdict: VALIDATED

For TapSSH MVP, **force AES-CTR + HMAC-SHA2-ETM** and avoid AES-GCM/chacha20-poly1305 in Workers. This makes SSH transport and userauth negotiation work on Cloudflare Workers.

The Workers-only backend direction is still viable.

## Recommendation for the real build

1. Carry this algorithm policy into the TapSSH SSH adapter:
   - preferred cipher: `aes128-ctr`, fallback `aes256-ctr`
   - preferred MAC: `hmac-sha2-256-etm@openssh.com`, fallback `hmac-sha2-512-etm@openssh.com`, then non-ETM SHA2
   - avoid AES-GCM until Web Crypto GCM patch exists
   - avoid chacha20-poly1305 until poly1305 WebAssembly issue is solved
2. Next spike should be **003: userauth + exec end-to-end**:
   - test password auth with valid credentials
   - test private key auth, ideally ed25519 and RSA if available
   - run `whoami`, `id`, `uname -a`, collect stdout/stderr/exit code
3. Then spike **004: fork/patch ssh2** so the Worker compatibility changes survive package installs.
4. Then spike **005: Durable Object session host** for persistent browser sessions.
