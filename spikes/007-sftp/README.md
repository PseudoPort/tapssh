# 007: SFTP list / read / write on Workers

## Question

Given that spikes 001-006 validated transport, both auth methods, and PTY shell on Cloudflare Workers, when we open an SFTP subsystem via `ssh2.Client.sftp()`, then the Worker should be able to list, write, read, rename, stat, and delete files in the user's home directory, including files large enough to exercise SFTP's chunked transfer.

## Test target

- Host: `203.0.113.42`
- Port: `2248`
- Username: `wahyu`
- Auth: ed25519 private key

## Approach

Added `POST /api/ssh/sftp` to the spike Worker. Body:

```ts
{
  host?, port?, username, password?, privateKey?,
  steps: Array<
    | { op: 'list', path: string }
    | { op: 'stat', path: string }
    | { op: 'readFile', path: string, encoding?: 'utf8' | 'base64' }
    | { op: 'writeFile', path: string, content: string, encoding?: 'utf8' | 'base64' }
    | { op: 'rename', from: string, to: string }
    | { op: 'unlink', path: string }
    | { op: 'mkdir', path: string }
    | { op: 'rmdir', path: string }
  >
}
```

Endpoint resolves `~` and `~/...` via `sftp.realpath('.')`, runs the steps sequentially against one SFTP session, and returns per-step results with timing and error capture.

## Sanity-test script

Twelve steps, executed in one SFTP session:

```
list   ~                               # baseline, expect 0 tapssh-007 files
writeFile ~/tapssh-007.txt  utf8  91 B (multilingual: en, id, fr, zh, ar)
stat   ~/tapssh-007.txt
readFile ~/tapssh-007.txt              # verify exact match
rename ~/tapssh-007.txt -> ~/tapssh-007.renamed.txt
list   ~                               # expect tapssh-007.renamed.txt
writeFile ~/tapssh-007.bin   base64 200,200 B (large)
stat   ~/tapssh-007.bin
readFile ~/tapssh-007.bin    base64    # verify byte-for-byte match
unlink ~/tapssh-007.renamed.txt
unlink ~/tapssh-007.bin
list   ~                               # expect clean
```

## Evidence

```json
{
  "ok": true,
  "elapsedMs": 837,
  "summary": [
    { "op": "list",      "ms": 16, "count": 47, "tapssh_entries": [] },
    { "op": "writeFile", "ms": 5,  "bytes": 91 },
    { "op": "stat",      "ms": 2,  "size": 91, "mode": 33204 },
    { "op": "readFile",  "ms": 5,  "bytes": 91, "match_text": true,
      "preview": "hello tapssh 007\\nLine 2 aksen é ñ ü 中文 العربية\\nlast line, no" },
    { "op": "rename",    "ms": 3,
      "from": "~/tapssh-007.txt",
      "to":   "~/tapssh-007.renamed.txt" },
    { "op": "list",      "ms": 5,  "count": 48,
      "tapssh_entries": ["tapssh-007.renamed.txt"] },
    { "op": "writeFile", "ms": 8,  "bytes": 200200 },
    { "op": "stat",      "ms": 2,  "size": 200200, "mode": 33204 },
    { "op": "readFile",  "ms": 12, "bytes": 200200, "base64_match_big": true,
      "decoded_len": 200200 },
    { "op": "unlink",    "ms": 2,  "path": "~/tapssh-007.renamed.txt" },
    { "op": "unlink",    "ms": 2,  "path": "~/tapssh-007.bin" },
    { "op": "list",      "ms": 5,  "count": 47, "tapssh_entries": [] }
  ]
}
```

`mode: 33204` is `0o100664` — regular file `rw-rw-r--`, the umask default of the test account.

## What worked

- `conn.sftp()` opens an SFTP subsystem on Workers via the AES-CTR transport without any extra crypto.
- `realpath('.')` resolves the user's home dir, used to expand `~` server-side.
- `readdir` works, returns full attrs (size, mode, mtime). On a 47-entry home dir the call took 16 ms cold and 5 ms warm.
- `writeFile` and `readFile` round-trip a 91-byte UTF-8 multilingual string byte-perfect (`match_text: true`).
- `writeFile` and `readFile` round-trip a 200,200-byte binary (chunked SFTP transfer) byte-perfect (`base64_match_big: true`). 8 ms write, 12 ms read.
- `rename` and `unlink` succeed and the next `list` reflects the change immediately.
- All 12 ops in one SFTP session: 837 ms total including SSH handshake and ed25519 auth. SFTP-only ops total ~67 ms.

## What did not work / remaining unknowns

- Did not test files > 2 MB (the MVP cap from PRD). 200 KB is enough proof of chunking, but should add a 5-MB stress test before MVP ship to confirm Worker memory and Durable Object limits behave.
- Did not test atomic save (write-temp + rename). Current write is direct; for a real editor the recommended pattern is `writeFile(path + '.tmp')` then `rename` to overwrite.
- Did not test directory operations (`mkdir`, `rmdir`) yet — endpoint supports them, just not exercised in this run.
- Did not test permission-denied paths. Should add a `/etc/shadow` read attempt to confirm we get a clean SFTP error rather than a crash.
- Did not test concurrent ops on a single SFTP session. SFTP allows pipelining; for the file browser we will likely run ops serially anyway, so this is low priority.
- Did not test reading/writing files with special chars in name (spaces, parens, accents). Should add to a follow-up smoke test.
- Big-file streaming is currently buffered in memory (`Buffer.from(...).toString('base64')`). For files near the 2 MB cap this is fine; beyond that we want to stream via `sftp.createReadStream` / `createWriteStream`. Tracked for later spike.

## Verdict: VALIDATED

SFTP works on Cloudflare Workers via the same `ssh2` patches we already have. List, read, write, rename, stat, unlink all succeed against the test target with multilingual UTF-8 and a 200 KB binary payload.

## Recommendation for the real build

1. The TapSSH file browser can use this exact Worker endpoint shape (renamed and authenticated properly) for MVP. No need for separate microservice.
2. For the inline editor save flow, do `writeFile(path + '.tmp.tapssh')` then `rename(path + '.tmp.tapssh', path)`. This avoids leaving a half-written file if the network drops mid-write.
3. For the 2 MB cap, enforce on the frontend (Monaco/CodeMirror buffer length check) and on the Worker (refuse `writeFile` over 2 MB with a clean 413). Saves users from an OOM at the boundary.
4. Add SFTP error-class mapping: convert `ssh2`'s SFTP errors into UI-friendly strings ('Permission denied', 'File not found', 'No such directory'). The `code` field in `ssh2` errors is the SFTP status code per RFC.
5. Move on to **Spike 008 — Durable Object session host**. This is the architectural spike: SSH connection lives inside a DO, browser connects via WebSocket, terminal/SFTP messages tunneled through, and a grace period preserves the session across page refresh. After 008 succeeds, MVP development can start.

## Status across all spikes so far

| Spike | Status |
|-------|--------|
| 001 worker-ssh | PARTIAL |
| 002 cipher-ctr | VALIDATED |
| 003 userauth-exec | VALIDATED |
| 004 patch-package | VALIDATED |
| 005 pubkey-auth | VALIDATED |
| 006 pty-shell | VALIDATED |
| 007 sftp | VALIDATED |
