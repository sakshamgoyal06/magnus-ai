# LifeOS: notes for Claude

- Never read from or write to the health app's Supabase project (`uktsxijrewbqjcjnrfdv`), repository (CrewAI) or Railway service. LifeOS has its own.
  The one link: LifeOS may GET the health app's read-only summary (`/api/health/lifeos/summary`, each person's token on `health_summaries.token`) and keep its own copy (`server/src/domain/health.ts`). Nothing else.
- This repository is public. Never commit personal data (Notion exports, journal text, list contents) or keys.
- Keep the user's original words on every item. Never translate Hindi or Urdu text.
- Every change Magnus makes shows as a card with Edit and Undo.
- `archive/` is read-only reference. Do not build, test or import from it.
- The filing check (`router-eval`) costs money on every run and is switched off. Never enable or run it without asking Saksham first, each time, and only ask for a change to filing itself. Limits and how: `docs/filing-check.md`.
