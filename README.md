# JARVIS Reactor + Dashboard

A Three.js arc reactor animation (`/`) and a live HUD dashboard (`/dashboard`) backed by a small Fastify API.
Press **D** anywhere (outside text fields) to switch views. While Jarvis streams a chat reply, the reactor
speeds up its particles and rings, even if you are on the animation view.

## Setup

Requires Node 20+ (tested on Node 24).

```bash
npm install                            # installs the frontend, then server/ via postinstall
cp server/.env.example server/.env     # then edit server/.env
npm run dev                            # Vite on :5173 + API on :3001 (proxied)
```

Open http://localhost:5173. Without a `GEMINI_API_KEY` the chat streams clearly labeled mock replies,
so everything works offline from any AI provider.

> npm 11 may skip install scripts. If `better-sqlite3` fails to load, run
> `npm approve-scripts better-sqlite3 esbuild --prefix server` and then `npm rebuild --prefix server`.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Frontend (Vite) and backend (tsx watch) together |
| `npm run build` | Typecheck, build the frontend to `dist/`, compile the server to `server/dist/` |
| `npm start` | Production: one Node process on `PORT` serving the API, `/ws` and the built frontend |
| `npm test` | Server tests (vitest): zod schemas, filename sanitizing, routes |
| `npm run typecheck` | TypeScript checks for frontend and server |

## Environment (`server/.env`)

Nothing here is ever sent to the browser.

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `3001` | API port (the Vite proxy expects 3001 in dev) |
| `CORS_ORIGIN` | `http://localhost:5173` | Comma-separated allowed origins (CORS and WebSocket) |
| `GEMINI_API_KEY` | empty | Optional (or add it in the dashboard's API KEYS panel). Empty means mock chat replies |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` | Any Gemini chat model id (server-side only) |
| `WEATHER_LAT` / `WEATHER_LON` | empty | Open-Meteo coordinates. Empty hides weather |
| `WEATHER_LOCATION` | `Local` | Label shown in the weather widget |
| `DRIVE_DIR` | `./drive` | Folder shown in DRIVE STORAGE (relative to `server/`) |
| `UPLOAD_MAX_MB` | `25` | Upload size limit |
| `DB_FILE` | `./data/jarvis.db` | SQLite file (tasks, notes, last 20 chat messages) |
| `LOG_LEVEL` | `info` | pino level. Message bodies are only logged at `debug` |

## API

All errors use `{ "error": { "code", "message", "details?" } }`. Inputs are validated with zod.
Rate limit: 300 req/min globally, 20/min for chat, 30/min for uploads.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Status, version, chat provider |
| GET | `/api/system` | CPU, memory, disk, battery, network rx/tx, uptime |
| GET | `/api/weather` | Open-Meteo current weather (cached 10 min, stale fallback) |
| GET/POST | `/api/tasks` | List / create `{ title, status?, estimate? }` (status: `pending`, `in_progress`, `completed`; estimate like `30m`, `2h`, `1d`) |
| PATCH/DELETE | `/api/tasks/:id` | Update `{ title?, status?, estimate?, done? }` (`done` is shorthand for completed/pending) / delete |
| GET/POST | `/api/notes?q=` | List (search matches title or text) / create `{ title?, text? }` (at least one) |
| PATCH/DELETE | `/api/notes/:id` | Update `{ title?, text? }` / delete |
| GET | `/api/files` | Files in `DRIVE_DIR` plus disk usage and upload limits |
| POST | `/api/files` | Multipart upload (field `file`); names sanitized, type allow-list, size limit |
| GET/DELETE | `/api/files/:name` | Download (always as attachment) / delete |
| GET | `/api/inbox` | Inbox via `InboxProvider` (mock today) |
| POST | `/api/chat` | `{ message }`, streams Server-Sent Events: `start`, `delta`, `done`, `error` |
| GET/DELETE | `/api/chat/history` | Last 20 messages / clear |
| WS | `/ws` | Pushes `system` every 2s, `speaking:start`, `speaking:end`, `audioLevel` (0..1) |

`audioLevel` is derived from how fast reply text streams, since the server has no real audio.

## Dashboard data: `src/services/` and `src/data/mock.js`

Every widget gets its data through `src/services/` (`chat.js`, `tasks.js`, `notes.js`, `weather.js`,
`system.js`). Each service calls the backend and, if the backend is unreachable, falls back to the
sample data in `src/data/mock.js`, so the dashboard always renders. Offline edits to tasks and notes
stay in the tab (marked LOCAL) and are never sent to the server. To plug in a different AI or data
source, change the service and keep its function signature (each file has a TODO).

## Mocked vs real

- **Real:** tasks, notes, chat history (SQLite), CPU / RAM / disk stats, CPU history chart, weather
  (Open-Meteo), storage usage, Gemini chat when a key is set, WebSocket events.
- **Simulated / sample:** the GPU gauge (labeled "sim": there is no cheap cross-platform GPU source),
  chat replies without a key (labeled MOCK AI), the brain status list (base values from `mock.js`,
  overridden by real signals: backend online, reply in progress, CPU load), and everything shown while
  the backend is offline (labeled SAMPLE / LOCAL / SIMULATED). The inbox API is still mock-only and is
  not shown in the current layout.
- **Browser-only:** text-to-speech (Settings → Voice), the camera preview and PNG snapshots
  (`getUserMedia`, nothing leaves the browser).

## Adding a real Gmail or Google Tasks provider

**Gmail.** `server/src/inbox/gmail.ts` contains a `GmailInboxProvider` stub with the steps. In short:

1. Create an OAuth client in Google Cloud (Gmail API, scope `gmail.readonly`) and store the client id,
   secret and refresh token in `server/.env`.
2. Implement `list(limit)`: exchange the refresh token for an access token, call `users.messages.list`,
   then `users.messages.get` with `format: 'metadata'`, and map each message to `InboxMessage`.
3. Return it from `createInboxProvider()` in `server/src/inbox/index.ts` when those env vars are set.
   The route and UI need no changes (the SAMPLE tag disappears because `mock` is false).

**Google Tasks.** Follow the same adapter pattern: define a `TaskProvider` interface with
`list/create/update/remove`, move the current SQLite calls in `server/src/routes/data.ts` into a
`SqliteTaskProvider`, and add a `GoogleTasksProvider` that uses the Tasks API
(`tasks.tasks.list/insert/patch/delete`, scope `tasks`). The `/api/tasks` contract stays the same.

## Project layout

```
src/                 React app (existing reactor code untouched except the store hook-up and cleanup)
  Reactor.jsx        Animation view; reads speaking/audioLevel from the shared store
  App.jsx            Router, fade transition, D hotkey, one WebSocket for both views
  store/             zustand: jarvis.ts (speaking, audioLevel, theme, connection, standby), chat.ts
  lib/api.ts         Typed API client (+ SSE chat stream)
  services/          Data seam for the dashboard (backend first, mock fallback)
  data/mock.js       Sample data used offline
  dashboard/         DashboardPage, HeaderBar, Panel, SettingsDrawer, widgets/, dashboard.css (scoped under .dp)
  app/               View switching (D key, 250ms fade) and the error boundary around the reactor
server/              Fastify + TypeScript API
  src/routes/        data (tasks, notes), files, chat
  src/inbox/         InboxProvider, mock, Gmail stub
  test/              vitest suites
```

The older dashboard prototypes (`src/components/hud`, `src/components/cyan`, `src/pages`) are no longer
routed and can be deleted. The previous Express/Gemini server is kept in `server/legacy/` for reference.
