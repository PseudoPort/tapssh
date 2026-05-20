# @tapssh/web

TapSSH frontend. Cloudflare Pages target.

- Vite + React 19 + TypeScript
- Tailwind v4 (no config file — `@import 'tailwindcss'` in `src/index.css`)
- Zustand for UI/session state
- Dexie for IndexedDB (server profiles, history, preferences)
- xterm.js + addon-fit (lazy-loaded inside `TerminalScreen` only when a
  session is attached)
- CodeMirror is planned for the inline editor; not added yet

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
  app/App.tsx           shell + bottom nav router
  components/           shared UI atoms
  screens/              ConnectScreen, TerminalScreen, FilesScreen, SettingsScreen
  store/                Zustand stores (UI screen, active session)
  lib/db.ts             Dexie schema + helpers
  index.css             Tailwind import + design tokens
  main.tsx              entry
```
