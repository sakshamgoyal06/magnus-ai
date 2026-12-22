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
  the request's connection and are pipelined, so a batch costs about one trip. Chat context, the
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

To measure again: Railway `http{service=magnus-ai}` rows have `total_duration` per path;
`captures.result.usage` has tokens per message.
