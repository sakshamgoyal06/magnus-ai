# Task dumps: Magnus coaches you through them

**How big the message is decides the path** (`countAsks` in `server/src/ai/router.ts`):

| Asks | Path |
| --- | --- |
| 1 | Saved as usual. |
| 2-3 | `coach: "quick"` (`COACH_QUICK`): saved at once with best-guess days, a 2-4 line reply, and at most two simple questions that would change a date. Answers move items with `reschedule`. |
| 4+, or "talk me through my day / help me plan" (`wantsCoaching`) | The full coaching below. |

An open coaching always comes first, so answers that list several things continue it instead of starting over.
"Take a breath" opens only their first two coachings (`CALM_FIRST`, counted by `result.coachStart`) or a dump of
8+ asks (`CALM_ASKS`). After that it opens with a short plain line.

**Open load** (`openLoad`): every message sees open to-dos in all, for today, and slipped. When today plus slipped
is 8 or more, or 25 or more are open, the first message that saves something that day ends with one line pointing
it out and offering to talk them through or put dates on them. It's recorded as `result.loadNudge = <day>`, so it
happens once a day.

When a message holds four or more separate things to do (`isTaskDump` in `server/src/ai/router.ts`,
built on `countAsks`, never for shared links), Magnus works like a coach instead of filing a card per line.

1. **The dump turn (`coach: "start"`)** saves nothing. The `COACH_START` prompt asks for a calm opener
   ("Okay, take a breath. Let's go through this one by one."), **What I heard** (every task as a clear
   finished state, grouped: has a clock / no deadline yet / routine), and **A few questions first**: every
   question needed to plan, all at once, numbered, with likely options. Code also drops any save or
   update the model makes on this turn (`COACH_HOLD`). The capture's `result.coach` is `asking`.
2. **The answers (`coach: "continue"`)**: while the latest capture (under 12 hours old) is `asking`, the next
   message gets `COACH_CONTINUE`. Magnus asks only what's still missing, or gives the final plan: the move for
   right now (first line, shown on the receipt), **Has a clock**, **No deadline, still matters**, **Your day**
   (a numbered order with times), and "Saved N things". Then he saves todos, reminders and events. Once
   something is saved, `result.coach` is `done` and the coaching ends.
3. **What's already on the plate** (`onThePlate` in `server/src/domain/captures.ts`): while coaching, Magnus also
   sees open items that are due today or slipped, items in progress, today's LifeOS events, and today's phone
   calendar. The chat sends that calendar as `calendar` on `/v1/captures/stream` (app `lib/api.ts`). These go
   into What I heard and the day plan, and are never saved again. Existing items can be moved with
   `update_item` action `reschedule` (`due_on`). Undo puts the old day back.

Server changes go live on deploy. Sending the phone calendar needs the next APK. Until then the plan uses
LifeOS items and events only.

**Dates Magnus can't see.** A single task tied to a trip, event, interview or deadline that has no date anywhere
in LifeOS ("tissue rolls for the Manali trip") is still saved with a guessed day, but Magnus asks one short
question ("When's the Manali trip?"). With the answer he saves the trip itself and moves what's tied to it with
`reschedule` (`due_on`, or `remind_at` for a reminder). Undo puts both back.
