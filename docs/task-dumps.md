# Task dumps: Magnus talks them through

When a message holds four or more separate things to do (`isTaskDump` in `server/src/ai/router.ts`,
built on `countAsks`), Magnus does more than file a card per line:

- **Model:** the message goes to the smart tier (Sonnet), as other multi-ask messages already do.
- **Prompt:** `TASK_DUMP` in `server/src/ai/claude.ts` is added after the context for that message only.
- **Filing, sharpened:** each real task is saved once with a clear finished-state title. Routine steps
  ("get ready", "go to office") are left out of the list. Vague ones get a first step. Due dates come
  only from what was said or the context, and guesses are marked `when_guessed`.
- **Reply, in this shape (Markdown, already rendered by the chat):**
  1. one line with the move for right now (shown alone on the receipt),
  2. **Has a clock**: things with a deadline and why,
  3. **No deadline, still matters**: the rest, saying which one moves a goal,
  4. **Your day**: a numbered order from now to tonight with rough times,
  5. at most two questions, only ones whose answer changes the plan.
- **Follow-ups:** an answer such as "the trip is on the 24th" can move a filed task with the new
  `update_item` action `reschedule` (`due_on`). Undo puts the old day back.

Server only. No new APK is needed: the app already renders Markdown replies and shows unknown update
actions as "Updated".
