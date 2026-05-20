# @tapssh/shared

Shared TypeScript types for TapSSH:

- WebSocket message protocol (browser ⇄ Durable Object SSH session)
- Local-storage data models (`ServerProfile`, `ConnectionHistoryEntry`, `UserPreferences`)
- `DEFAULT_PREFERENCES` constants

This is a TS-only library. Consumers get type-only output through the
declared `dist/` build (run `npm -w @tapssh/shared run build` once before
typechecking the rest of the workspace).
