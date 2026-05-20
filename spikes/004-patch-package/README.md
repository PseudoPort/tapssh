# 004: Persist ssh2 patches via patch-package

## Question

Given that spikes 001-003 modified `node_modules/ssh2/lib/protocol/crypto.js`, `node_modules/ssh2/lib/agent.js`, and `node_modules/cpu-features/lib/index.js` to make the SSH client run on Cloudflare Workers, when those changes are captured by `patch-package` and reapplied via a `postinstall` hook, then a clean `rm -rf node_modules && npm install` should restore the patches automatically and the spike-003 end-to-end SSH test should still pass.

## Why this matters

Without persisted patches, every fresh install resets the Worker to a non-functional state. `patch-package` is the right tool here: small diffs, lockfile-friendly, easy to upgrade `ssh2` later. A fork was rejected because the diff is tiny and would mean tracking `ssh2` upstream by hand.

## Steps performed

1. Installed `patch-package` and `postinstall-postinstall` as dev dependencies.
2. Added `"postinstall": "patch-package"` to `package.json` scripts.
3. Generated patches with `--exclude '(build/Makefile|build/config\.gypi)'` to drop noisy node-gyp build artifacts that contained machine-specific absolute paths and would never apply cleanly elsewhere.
4. Verified resulting patches are minimal and only touch the three Workers-compat lines.
5. Wiped `node_modules` and `package-lock.json`, ran a clean `npm install`. `patch-package` ran via the postinstall hook and applied both patches automatically.
6. Started `wrangler dev` and re-ran the spike-003 end-to-end SSH harness against the same target.

## Patch sizes

- `patches/cpu-features+0.0.10.patch`: 14 lines, replaces native `.node` binding loader with a pure-JS stub.
- `patches/ssh2+1.17.0.patch`: 54 lines, two diffs — `agent.js` Pageant `__dirname` and `protocol/crypto.js` (native binding require obfuscation + poly1305 init no-op).

Both patches are version-pinned. If `ssh2` or `cpu-features` is upgraded, `patch-package` will warn the diff no longer applies cleanly and we will regenerate.

## Evidence

Clean reinstall log:

```txt
> postinstall
> patch-package

patch-package 8.0.1
Applying patches...
cpu-features@0.0.10 ✔
ssh2@1.17.0 ✔

added 102 packages, and audited 103 packages in 19s
```

End-to-end SSH test against `wahyu@203.0.113.42:2248` after fresh install:

```json
{
  "ok": true,
  "elapsedMs": 1393,
  "exitCode": 0,
  "handshake": {
    "kex": "ecdh-sha2-nistp256",
    "cs": "aes128-ctr",
    "sc": "aes128-ctr"
  },
  "stdout": "tapssh-spike-004-postinstall-ok\nwahyu\nTue May 19 04:00:10 UTC 2026\n",
  "stderr": "",
  "error": ""
}
```

`tapssh-spike-004-postinstall-ok` is the marker string from this run, proving the SSH path still works after `node_modules` was wiped.

## Verdict: VALIDATED

`patch-package` correctly persists the three Workers-compat changes across fresh installs. SSH end-to-end against the test host still works with `aes128-ctr` + `ecdh-sha2-nistp256` after a clean install. TapSSH development can continue from here without losing patches every time someone clones the repo.

## What did not work / remaining unknowns

- We did not test `pnpm` or `yarn` workflows. `patch-package` supports them but the postinstall command might need adjustment if the project later moves off `npm`.
- We did not lock the `ssh2` and `cpu-features` versions in `package.json`. They are currently pinned by `package-lock.json`, but a `^` range in `package.json` would let a major upgrade slip through and break the patch silently. Mitigation: pin to exact versions in `package.json` once the real TapSSH project starts.
- Build artifacts under `node_modules/ssh2/lib/protocol/crypto/build/` and `node_modules/cpu-features/build/` still get generated on install. They have machine-specific paths but are excluded from the patch. If these files are ever touched by the build, they should not interfere with the Workers bundle because Wrangler only follows JS imports.
- The patches still leave the `try { require(...) } catch {}` block live. On install with `npm`, native binding builds may print scary errors during `node-gyp` runs but they do not actually break anything because `ssh2` falls back to pure JS. We should consider adding `--ignore-scripts` later if the build chatter becomes annoying.

## Recommendation for the real build

1. When the real TapSSH project starts, mirror this setup:
   - `patch-package` + `postinstall-postinstall` as dev deps.
   - `patches/ssh2+1.17.0.patch` and `patches/cpu-features+0.0.10.patch` checked into the repo.
   - Exact-pin `ssh2` and `cpu-features` in `package.json` so a `~`/`^` upgrade cannot silently invalidate the patches.
2. Add a CI sanity check that runs `npm ci` plus `npx wrangler deploy --dry-run` to catch a patch failure early.
3. Move on to **Spike 005 — Private-key auth (ed25519 + RSA)** to validate the second auth method MVP needs.
