# Task dumps: Magnus coaches you through them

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
