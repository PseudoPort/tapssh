# @tapssh/web

TapSSH frontend. Served by the Worker.

- Vite + React 19 + TypeScript
- Tailwind v4 (no config file — `@import 'tailwindcss'` in `src/index.css`)
- Zustand for UI/session state, the connect form and unsaved edits
- Dexie for IndexedDB (recent servers, login history, trusted host keys)
- xterm.js + addon-fit (lazy-loaded inside `TerminalScreen` only when a
  session is attached)
- CodeMirror 6 for the inline editor

## Dev

```bash
npm -w @tapssh/web run dev    # http://localhost:5173
```

The dev server proxies `/api` and `/ws` to `http://localhost:8787` so the
worker dev server can run side by side.

## Production build

```bash
npm -w @tapssh/web run build
```

## Layout

```
src/
  app/App.tsx             shell + bottom nav router
  components/             shared UI atoms, the file editor
  screens/                ConnectScreen, TerminalScreen, FilesScreen, SettingsScreen
  store/                  Zustand stores (UI, active session, connect form, unsaved edits)
  lib/db.ts               Dexie schema + helpers
  lib/session-storage.ts  which sessions this browser can get back to
  lib/terminal-link.ts    WebSocket of the terminal: reconnect, catch up, acks
  lib/terminal-input.ts   typing, key bar, pasting
  lib/sftp-client.ts      WebSocket of Files: requests, uploads, downloads
  index.css               Tailwind import + design tokens
  main.tsx                entry
```
