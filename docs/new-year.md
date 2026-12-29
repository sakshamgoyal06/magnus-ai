# New Year journey

A full-screen journey that closes out the year and sets up the next one so it holds up.

**When it shows.** From 15 Dec to 31 Jan, Today pops it up at most once per app open, until it's done.
"Later" brings it back tomorrow (opening the journey also counts as Later, so leaving halfway doesn't nag
the same day). "Not this year" stops the pop-up. While it's open a card sits on top of Today. Goals has a
"Plan <year>" card that opens it any time (`force=1` outside the window plans the current year).

**Steps.** Intro (2026 → 2027) · last year's letter, if one is due · the year in numbers (days showed up,
things done, captures, journal entries, goals done, best streak, best month, Board pictures that came
true) · rating 1–10 + wins (goals done and came-true cards as chips) · lessons · what stays behind ·
a call on each open goal (Keep going / Level up / Done / Let go) · a word for the year + optional line ·
up to 4 goals (kept and levelled-up goals pre-filled) · per goal: picture, how you'll know on 31 Dec,
Q1–Q4 milestones, the steady action (daily / weekdays / pick days), fail-safe 1 the bad-day minimum,
fail-safe 2 an if-then · a letter to next December · the year on one page → Lock in (confetti).

**Breakdown.** The built-in breakdown (app `lib/newYear.ts`) shows at once; Haiku's (`POST /v1/year/breakdown`,
`ai/newYear.ts`, 6 s wait) replaces it unless they've started editing. The flow never waits on Magnus.

**Saving** (`POST /v1/year/finish`, one call, idempotent on `finishKey`):
- Done / Let go close the goal (let go = a decision item). Level up makes a new goal and closes the old one as done (`built_on`).
- Each year goal: `year`, `milestones`, `habit`, `minimum`, `fail_safe` on `goals`; first goal per pillar becomes focus.
- The steady action becomes a todo on the goal that repeats (comebacks `recurring`), notes carry the minimum and the if-then.
- A fresh season: north star = their line or "2027: <word>", pillars in goal order, minimums as non-negotiables
  (so they show on Minimum viable days), review in 91 days (the Q1 check).
- `year_reviews` keeps the look back, word, stats and the letter (opens 15 Dec next year).
- Pictures go to the Board after save, on their goal with the if-then as the plan; a full pillar goes to Later.

The draft lives on the phone (kv `newYear.draft.<year>`), so leaving halfway resumes where they were.

Needs `supabase/migrations/20261221000000_new_year.sql` (also `lifeos/sql/new_year.sql`).

**Afterwards.** The last page offers to turn one of the goals into daily steps ([goal-path.md](goal-path.md)). A goal that
is already locked in keeps its own milestones, small version and date when the journey is done again.
