# Organize: anything you say files itself

Design doc: kept privately. This note covers how the code fits together.

## Flow
1. A capture arrives (chat, voice, share, Gmail). `processCapture` keeps the raw words.
2. Fast path (code) handles exact commands, including "add X to <your list name>".
3. Otherwise Haiku (Sonnet for long dumps) reads it with an organize context: your lists with
   descriptions, people, recent routing lessons and related items found by full-text search.
4. Each save carries `confidence` and up to two `alternatives`.
   - 0.8 and up: filed.
   - 0.5 to 0.8: filed with a "guess" mark and a Move link on the receipt.
   - Below 0.5: filed with `needs_sort`, shown in the Unsorted tray on Today.
5. Moving anything records a `routing_lessons` row. The last lessons go into the next prompt.
6. Feelings said in chat become `captures.journal_candidates`. Nothing enters the journal until
   you tap Keep (Journal tab any time, Today after 6 pm).

## Gating
The app sends `x-lifeos-features: organize`. Without it (older APKs) the server behaves as
before: starter lists only, no new kinds, no new card types.

## Data
- `lists` (slug is what `items.list` stores), starter lists inserted lazily.
- `people`, `item_people` (roles with, for, about, owed_by, seen, wants).
- Watch list views: Mine, Together (not seen by them, their wants first), For someone
  (things you finished that they haven't seen).
- `items.confidence`, `routed_by`, `alternatives`, `needs_sort`; kinds memory, principle, question.

## Eval
`npm run eval -- cases.jsonl` in `server/` scores the router on labelled cases. It needs
`ANTHROPIC_API_KEY`. Keep real cases out of this public repo.
