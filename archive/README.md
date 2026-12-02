# Archive

Nothing in this folder is built, tested or deployed. It is kept so earlier work can be read later.

| Folder | What it was | Parked |
|---|---|---|
| [`python-rebuild/`](python-rebuild/README.md) | The clean-room Python rebuild of Magnus (FastAPI, Telegram `/start`, Supabase). It reached Day 1 of a 21-day plan. | 2 Dec 2026 |

The same code is also frozen on the branch `archive/python-rebuild-day1` (commit `0baaf1e`), so `git checkout archive/python-rebuild-day1` gives the repo exactly as it was. Full history stays on `main` too.

## Other places earlier work lives

- **Telegram-era Magnus (Aug to Sep 2026)** is archived in the private health app repository, under its own `archive/` folder. It holds the Notion, Google Calendar, lists and morning brief code. This repo does not copy it, because that repo is private.
- **Notion data** (the Magnus space: Journal, Morning Briefs, Watchlist, Reading, Travel, Food, Music, Poetry, Stories, Goals, Life tasks, Ideas and Todos, Grocery List, Daily Check-ins) stays in Notion, unchanged. `server/scripts/export-notion.ts` snapshots it to JSON outside this repo and the importer loads it into the LifeOS database. Personal data is never committed here: this repository is public.

## Notes on the Python rebuild

- Its Supabase migration (`20260917051947_day1_baseline`) was applied to the Supabase project that is now the **health app's live database**. LifeOS does not use that project.
- Its Railway service started `uv run uvicorn magnus.api.main:app`. With the code moved here, that service will no longer build from `main`; remove it in Railway or point it at `server/` once the LifeOS server is configured.
