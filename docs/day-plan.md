# Planning a day

Today's first block, the Plan the day screen (`app/src/app/plan.tsx`) and "plan my day" in Chat show one thing: a day on
the clock, with one line saying whether it fits.

## How it works

- `server/src/domain/dayPlan.ts` lays the day out. Plain code, no database, no model: the same day gives the same plan.
- `server/src/domain/planner.ts` reads the day (to-dos due or ringing that day, routines, LifeOS events, the phone's calendar,
  work hours) and saves changes.
- `server/src/routes/plan.ts` is the API: `POST /v1/plan/:day`, and `/change`, `/say`, `/undo` under it.
- `server/src/ai/planSay.ts` is the only model call (Haiku): it turns "gym at 8, photos on Sunday" into changes. It costs
  nothing until someone types or says a change.

The draft is worked out on every read. Only what the person decided is kept: `day_log.plan` holds where things were put, and
`day_log.approved_at` says the day is locked in. There is no migration.

## The order

1. Calendar events and things with their own reminder.
2. What they placed by hand. An overlap is shown, never undone.
3. Getting ready, lunch and dinner. Dinner moves up to an hour later when that makes room for something.
4. A plan already made.
5. Everything else: what moves a focus goal, then musts, shoulds, to-dos, nice-to-haves.

Things in one place are one trip (20 min each way). 10 min between things. Only work, or things of 15 min or less, go inside
work hours. Errands that need a shop or an office stay between 10:00 and 20:30.

## When it doesn't fit

`findCuts` finds the fewest, softest things to move. "Make it fit" moves to-dos to the roomiest of the next six days and lets
routines skip that day. Musts, things with their own time and things placed by hand are never moved.

## Rules worth keeping

- **A planned time doesn't ring.** Only a thing's own reminder does, and moving that thing moves its reminder. On a locked
  day a routine's reminder follows the plan for that day only (`ringFromPlan`, in the early morning job).
- **Late** means locked in, and something planned 30 min ago or more is still open. The rest is laid out again from now, and
  nothing is saved until they tap Replan.
- **Every change returns what undoes it**, and the screen shows it with Undo. An undo is refused if the plan, or anything it would put back, has changed since.
- **A length given for a to-do is remembered.** A routine's is for that day only.
- "Plan my day" in Chat is matched in code (`asksForPlan`) only when the whole message says that, and only for apps that send
  `plan` in `x-lifeos-features`. The router's prompt is untouched, so filing is not affected.
