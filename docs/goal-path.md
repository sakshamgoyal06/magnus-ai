# The path: a goal, turned into days

Saksham, 29 Dec 2026: "we also need the journey on how to break down a user's goal in daily steps and milestones and
then lock them in to lead them to completion. If it exists now, revamp it."

What existed: the New Year journey saved four quarterly milestones nobody saw again, and one vague habit that repeated
all year. Goals had no way to break a goal down, or to add one outside a season.

## The idea

Goal → 3 to 5 milestones → small steps to the **current** milestone only → one step on each goal day.

- **A step has no date.** Steps are a queue. Miss a day and the same step is there next time; nothing goes overdue.
- **Spare days** are the one number for how it's going: goal days left before the milestone, less the goes left. Plans
  are laid out with 1.25 to 1.5 times the days they need, so an ordinary bad week doesn't break one.
- **Later milestones get their steps when you arrive**, from how the last stretch really went and any reasons given for
  changing the plan.
- **The small version counts.** It keeps the day, but doesn't finish the step.
- **It asks for less when it's going badly.** Two goal days missed: the small one leads. Three missed, or not enough days
  left: it offers to change the plan. "Keep it" is quiet for a week. Vacation and sick days never count as missed.
- **Locked means changed only on purpose**: a smaller step, fewer days, a later date or more days. Each says what it does
  to the date, and is kept with the reason.
- **Done steps don't make a milestone true.** It asks "Did you make it?" first. "I'm already there" works any time.

## The journey (`app/src/app/path/new.tsx`)

Goal → where you are now → your days and time → the way there → first steps → when it gets hard → hold to lock it in.
The draft stays on the phone. Magnus asks the questions and writes the plan; everything in it can be changed. Code sets
every date and says when it won't fit, with a later date, more days or a smaller goal as ways out. If Magnus can't be
reached there is a simple built-in plan (`server/src/domain/pathBuiltIn.ts`).

Ways in: Goals ("New goal", "Break it into daily steps") and the last page of the New Year journey.

## How it's built

- The daily step **is** the goal's routine and its repeating item. Its title becomes the next step, so reminders, What
  now, the week check, modes, widgets and Done from anywhere work unchanged. A New Year habit becomes the daily step, not
  a second reminder. `syncPaths` (`server/src/domain/path.ts`) turns ticks into progress and takes undone ones back.
- Because the title moves on, anything that lists what was *done* asks `doneAs` for the title it was done under.
- `pathPlan.ts` is the arithmetic, no database or model. `path_log` has one row per step done; progress is counted from
  it, never stored.
- A tap can arrive twice or late (offline). `had` and `day` on `/tick`, `milestoneId` on `/reached` and `had` on
  `/change` make each count once, on its own day.
- Questions and splitting a step use the fast model; the plan and each new stretch use the smart one.

Needs `supabase/migrations/20261229000000_goal_paths.sql`. Until it's run, goals have no paths and the rest works as before.
