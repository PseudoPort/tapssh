# @tapssh/web

TapSSH frontend. Served by the Worker.

- Vite + React 19 + TypeScript
- Tailwind v4 (no config file — `@import 'tailwindcss'` in `src/index.css`)
- Zustand for UI/session state, the login, questions and unsaved edits
- Dexie for IndexedDB (servers, login history, trusted host keys)
- xterm.js + addon-fit (lazy-loaded inside `Terminal` only when a session is
  attached)
- CodeMirror 6 for the editor (lazy-loaded with the first file)
- Pictures painted by code, see [art/README.md](art/README.md)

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
art/                      paints the pictures in src/art
src/
  app/App.tsx             the shell: which screen shows, back gesture, keyboard
  screens/                Home (list of servers), ServerForm, Settings
  components/
    Workspace.tsx         one server: terminal, files and editor, side by side or in tabs
    Terminal.tsx          with KeyBar, SelectPage and EndedPanel
    Files.tsx             with Transfers and the menus
    FileEditor.tsx        opens, saves and keeps drafts. Editor is the text itself
    LoginSheet.tsx        password or key, connecting, identity of the server
    Layer.tsx             sheets, menus and pages on top of the rest
    Questions.tsx         questions and notes, instead of confirm() and alert()
    Button, Field, Cap    painted parts
  store/                  Zustand stores (screens and settings, session, login, questions, unsaved edits)
  lib/db.ts               Dexie schema + helpers
  lib/session-api.ts      requests to the worker about a session
  lib/terminal-link.ts    WebSocket of the terminal: reconnect, catch up, acks
  lib/terminal-input.ts   typing, keys, pasting
  lib/sftp-client.ts      WebSocket of Files: requests, uploads, downloads
  lib/back.ts             lets the back gesture close what is on top
  lib/layout.ts           phone, phone on its side, or computer
  index.css               Tailwind import, colours, painted buttons and boards
  main.tsx                entry
```
