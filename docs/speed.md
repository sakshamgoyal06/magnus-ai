# Why Magnus felt slow, and what was done (Dec 2026)

Measured on 21 Dec 2026 from the Railway HTTP log and the captures table:

- Every database round trip from the server takes about 0.1 s. The server runs in Railway's
  Singapore region and the database is Supabase in Mumbai (ap-south-1), reached through the pooler.
  A tap such as Done or an edit made 6-7 trips (0.8-1 s). A chat message made about 35 (about 4 s)
  before and after the model.
- Haiku thought before filing even at effort low: a one-line voice note used about 800 output
  tokens for one saved card. Voice notes also waited for a second Haiku call (the tidy) first.
- The prompt cache was almost never hit (cache reads 0): messages come more than 5 minutes apart.

What changed:

- Reads that don't depend on each other are sent together (`Promise.all`). On postgres.js they share
  the request's connection. (This was meant to cost one trip per batch, but didn't: see 23 Dec below.) Chat context, the
  capture pipeline, closest open items and the money summary do this now.
- The per-request `set_config` (user and role for row-level security) is sent right behind
  `begin` and the first query instead of on its own trip. Postgres runs them in order, and a failure
  fails the transaction. Covered by the real-Postgres test in `db.test.ts`.
- A checked sign-in is trusted for 30 s (`SIGNED_IN_MS` in app.ts); changing the user, signing out,
  disabling or deleting forgets it at once.
- Haiku (the everyday chat tier) and the voice tidy answer without thinking first.
  `LIFEOS_FAST_THINKING=adaptive` turns thinking back on for the chat tier. Sonnet still thinks.
- The fixed instructions are cached for 1 hour instead of 5 minutes.

Still slow on purpose or for now:

- A long brain dump goes to Sonnet, which writes every item with its full details (one on
  21 Dec was 7,500 output tokens, about 50 s). The task-dump coaching flow changes this.
- Every trip is still about 0.1 s. Putting the server and the database in the same region would
  make each one a few milliseconds; Railway has no India region, so that means a Supabase project
  in Singapore (ap-southeast-1) and moving the data.

## 23 Dec 2026: still slow, and why

The batches above saved almost nothing. With `prepare: false` (needed for the pooler), postgres.js
first asks Postgres for the parameter types of every query that has parameters. That is one more
trip per query, and it stops the queries behind it from being sent. `begin` and `commit` were trips
of their own too. In production `/pings` took 3.6 s (median), `/today` about 2 s, `/week` 0.8-1 s.

Server:

- `db.ts` remembers each query's parameter types after its first run, so from then on a batch
  really is one trip.
- `asUser` sends `begin` + `set_config` in one message with the first query right behind it. Four
  connections stay open. The role is set before any query runs; real-Postgres tests in
  `db.test.ts` cover it (they need `LIFEOS_TEST_PG_URL`, so CI skips them).
- GET answers go out before the commit trip. Writes still wait for their commit.
- Today, week, pings, lists, board, year and chat read in batches, and stop writing rows that
  haven't changed (`last_open` on every open made requests wait for each other, up to 1.9 s).

On a test bench (local Postgres 16 with 90 ms added per trip, model faked), before and after:

| | before | after |
|---|---|---|
| `/today` | 2203 ms | 190 ms |
| `/pings` | 4515 ms | 941 ms |
| `/week` | 1109 ms | 98 ms |
| `/lists` | 830 ms | 95 ms |
| `/unsorted` | 367 ms | 94 ms |
| Done tap | 830 ms | 381 ms |
| Edit an item | 928 ms | 288 ms |
| Chat, without the model | about 4 s | about 1 s |

App:

- "N waiting to send, tap to retry" showed for every message, because the strip counted everything
  in the send queue, including a message Magnus was still answering. It now shows only after a send
  has failed (`waitingToSend` in `logic.ts`).
- Blocks and tabs showing the same data share one request (`sharedLoad.ts`); `/today`, `/week`,
  `/lists` and `/unsorted` used to load twice.

To measure again: Railway `http{service=magnus-ai}` rows have `total_duration` per path;
`captures.result.usage` has tokens per message.
