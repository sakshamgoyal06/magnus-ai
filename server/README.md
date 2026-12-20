# LifeOS server

Node 22 + TypeScript + Express. Takes captures from the Android app (voice is typed out on the phone by Google speech recognition), asks Claude to file them, and serves items, Joy lists, goals, modes and What now?.

## Run locally

```bash
cp .env.example .env   # fill LIFEOS_DATABASE_URL (the LifeOS project), LIFEOS_OWNER_TOKEN, ANTHROPIC_API_KEY (ELEVENLABS_API_KEY is optional and only used if a client uploads audio; SONIOX_API_KEY turns on live voice, see docs/voice.md)
npm install
npm run dev            # http://localhost:8080/health
npm test               # in-memory Postgres (PGlite) with the real migrations; no network, no keys
```

The server refuses to start if `LIFEOS_DATABASE_URL` points at the health app's Supabase project.

## Endpoints (all under `/v1`, `Authorization: Bearer <LIFEOS_OWNER_TOKEN>`)

| Route | Does |
|---|---|
| `POST /captures` | Multipart: `clientId`, `kind` (text, voice, photo, share), `text`, `sharedUrl`, `sharedApp`, `capturedAt`, files `audio` and `images`. Idempotent on `clientId`. Returns action cards. 503 means "retry later". |
| `POST /captures/:id/undo` | Reverses everything one capture did |
| `GET /items` | Filters: `list`, `type`, `status` (comma list), `someday`, `since` (sync: includes deleted rows) |
| `POST /items` · `PATCH /items/:id` · `DELETE /items/:id` · `POST /items/:id/restore` | Manual add, edit, delete, undo delete |
| `POST /items/:id/status` | `start`, `done` (+ rating, note), `pause` (+ reason, resume trigger), `resume`, `drop`, `reopen` |
| `POST /items/:id/progress` | `add`, `set` or `stage` |
| `GET /today` | Score, day mode, life mode, north star, focus, due items, items back from a pause |
| `POST /day/score` | `{score}` from the health app or `{tap: good, okay, low}` |
| `POST /what-now` | `{minutesFree, notNow[]}` → one pick with why |
| `POST /sessions` | Pomodoro rounds |
| `GET /modes/active` · `POST /modes` · `POST /modes/:id/end` | Life modes |
| `GET /goals` · `POST /goals` · `POST /goals/:id/focus` · `POST /goals/:id/close` | Goals, one focus per pillar |
| `GET /season` · `PUT /season` | North star, pillar order, non-negotiables, day times |
| `GET /lists/summary` · `GET /lists/:list/surprise` | Shelf counts and the year shelf; Surprise me |

## Old Notion data

```bash
NOTION_TOKEN=... npm run export:notion            # writes ../private/notion-export/<date>/ (gitignored)
npm run import:notion -- ../private/notion-export/<date> --dry-run
npm run import:notion -- ../private/notion-export/<date>
```

The export is read-only on the Notion side. The import is safe to run twice.

## Deploy (Railway)

New service from this repo, root directory `/server`, builder Dockerfile. Set the variables in `.env.example`. Schema changes go through `supabase/migrations/` and are applied to the LifeOS project, never at boot.
