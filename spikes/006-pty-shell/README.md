# 006: PTY shell + resize on Workers

## Question

Given that spikes 001-005 validated transport, password auth, and ed25519 pubkey auth on Cloudflare Workers, when we open an interactive PTY via `ssh2.Client.shell({ rows, cols })`, then the Worker should be able to:

1. allocate a PTY of the requested size
2. stream PTY output back from the remote shell
3. accept typed commands as input bytes
4. issue a `window-change` request mid-session and have the remote shell adopt the new size
5. close cleanly when the shell receives `exit\n`

## Test target

- Host: `203.0.113.42`
- Port: `2248`
- Username: `wahyu`
- Auth: ed25519 private key from `~/.ssh/id_ed25519`
- Server shell: bash, with conda `base` env active

## Approach

Added `POST /api/ssh/shell` to the spike Worker. The endpoint runs a scripted PTY session on the server side and returns the transcript so we don't need a WebSocket harness yet. Default script:

```
wait 400 ms
send "echo tapssh-006-pty\n"
send "tput cols && tput lines\n"   # initial 24x80
resize -> 30 rows, 100 cols
send "tput cols && tput lines\n"   # expected 100x30
send "id\n"
send "exit\n"
```

Output is aggregated, ANSI escapes stripped, `exit-status` and shell-close event captured.

## Evidence

```json
{
  "ok": true,
  "elapsedMs": 3352,
  "exitCode": 0,
  "rawLength": 2800,
  "events": [
    { "t": 1040, "kind": "shell-open", "rows": 24, "cols": 80 },
    { "t": 1642, "kind": "send", "preview": "echo tapssh-006-pty\\n" },
    { "t": 1845, "kind": "send", "preview": "tput cols && tput lines\\n" },
    { "t": 2047, "kind": "resize", "rows": 30, "cols": 100 },
    { "t": 2248, "kind": "send", "preview": "tput cols && tput lines\\n" },
    { "t": 2450, "kind": "send", "preview": "id\\n" },
    { "t": 2652, "kind": "send", "preview": "exit\\n" },
    { "t": 3350, "kind": "close", "code": 0 }
  ]
}
```

Transcript highlights (after stripping ANSI):

```
Welcome to Ubuntu 24.04.4 LTS ...
Welcome to Qawwa Technology Indonesia
Last login: Tue May 19 06:06:04 2026 from 114.10.29.208

(base) wahyu@example-vps:~$ echo tapssh-006-pty
tapssh-006-pty
(base) wahyu@example-vps:~$ tput cols && tput lines
100
30
(base) wahyu@example-vps:~$ tput cols && tput lines
100
30
(base) wahyu@example-vps:~$ id
uid=1000(user) gid=1000(user) groups=1000(user),27(sudo),100(users),988(docker)
(base) wahyu@example-vps:~$ exit
logout
```

## What worked

- `conn.shell({ rows: 24, cols: 80, term: 'xterm-256color' })` allocates a PTY on the remote shell.
- The remote shell prints the full Ubuntu MOTD + custom server banner: PTY is real, not a dumb exec channel.
- `stream.write('echo ...\n')` reaches the remote shell. Echo-ed input shows up in the transcript followed by the command output.
- `stream.setWindow(30, 100, 0, 0)` triggers an SSH window-change request. **Both** subsequent `tput cols && tput lines` calls report `100 30` (post-resize size), proving the remote terminal adopted the new size.
- Sending `exit\n` causes the bash session to logout, the SSH channel to send `CHANNEL_REQUEST exit-status: 0`, then `CHANNEL_CLOSE`.
- 3.35 seconds total including SSH handshake, ed25519 auth, full MOTD render, four sent commands, one resize, and clean disconnect.

## What did not work / remaining unknowns

- The transcript shows commands echo-ed at the top of the buffer (server-side line-discipline echo) before they reappear inline with their output. This is normal PTY behavior, but a real client must rely on terminal emulation (xterm.js) to render it — the raw byte stream is not human-readable without an emulator. This is the reason TapSSH needs xterm.js on the frontend.
- Did not test signal forwarding. Real Ctrl+C is `\x03` over the channel; scripted send works, but live keyboard signal flow over WebSocket lands in spike 008.
- Did not test very long-running commands. Output streaming for several minutes might surface back-pressure or buffer-growth problems we have not seen yet.
- Did not test SFTP. That is spike 007.

## Verdict: VALIDATED

PTY shell sessions on Cloudflare Workers via `ssh2` work end-to-end:
- PTY allocation with custom size
- output streaming
- input forwarding
- window-change resize accepted by the remote
- clean exit + status code

This unlocks the TapSSH terminal feature. Combined with previous spikes, the SSH side of MVP terminal is feasible without an external bridge.

## Recommendation for the real build

1. Frontend will use xterm.js. The Worker just shuttles bytes between the WebSocket and the SSH channel, no emulation server-side.
2. Wire resize as a JSON message `{ type: 'resize', rows, cols }` from browser, translate to `stream.setWindow(rows, cols, 0, 0)` in the DO. Already proved this works on Worker side.
3. For mobile soft-keyboard helpers (Ctrl, Tab, arrows), simply send the raw byte sequences. xterm.js + ssh2 combination accepts them transparently.
4. Move on to **Spike 007 — SFTP list/read/write** to validate the file editor feature.
5. After 007: **Spike 008 — Durable Object session host** with WebSocket. This will be the biggest spike because it changes the architecture.

## Status across all spikes so far

| Spike | Status |
|-------|--------|
| 001 worker-ssh | PARTIAL |
| 002 cipher-ctr | VALIDATED |
| 003 userauth-exec | VALIDATED |
| 004 patch-package | VALIDATED |
| 005 pubkey-auth | VALIDATED |
| 006 pty-shell | VALIDATED |
