# @tapssh/shared

Shared TypeScript types for TapSSH:

- WebSocket message protocol (browser ⇄ Durable Object SSH session)
- Local-storage data models (`ServerProfile`, `ConnectionHistoryEntry`, `UserPreferences`)
- `DEFAULT_PREFERENCES` constants

This is a TS-only library with no build step: it exports its TypeScript source
directly (`src/index.ts`).
