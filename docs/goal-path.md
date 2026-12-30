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

# Logging what you did, and keeping what you made

Saksham, 30 Dec 2026: "my logging is able to tell what I've done, what I've not done, and the things that I finished I'm
able to store also. So for poem to edit later, for books I'm able to say okay, this is in my read list and this is what
I've read." And: every goal ends in done or not done, but it gets there through milestones and daily steps.

- **A milestone is known by a number or by your word.** A goal has up to three numbers (`tracks`): `count` (finished
  things on one of your lists), `best` (most in one go), `total` (adds up), `latest` (newest reading). A milestone can
  point at one: "4 poems", "3 km". It's marked reached by itself when the number gets there, and opens again if the log
  is taken back. "Not yet" holds it open.
- **Alongside.** A milestone can run next to the others with no step of its own: saving for a trip while planning it.
- **A log can be the step.** One sheet: a line of the poem, pages of a book, a number, or a few words. It ticks the day
  as the step or the small one, or is just kept. A missed day can be filled in for a week.
- **Lines build a draft.** Each logged line is added to the piece being written, an item on its list. "It's finished"
  gives it a name and counts it. It's an ordinary item, so it opens and changes like any other. A finished book does the
  same on Read. Finishing it from the list counts too; "Don't count it" leaves it out.
- **Day by day** shows the last four weeks: done, not done, what was logged. No streaks.
- **From chat and the journal.** "Wrote a line today: ..." is logged through `log_goal`, on a card with Edit and Undo.
  Words are kept exactly as written.
- **Magnus Health** can tick an exercise step (`by_workout`) and bring the weight. Read only.
- **If the steps run out before the number**, the last repeating step goes on in fives instead of asking for a new plan.
- **Older goals** come in at `path/setup`: a plan is drafted for each focus goal without a path, on the days it has.
  Nothing changes until one is locked. The time shown is the time it gets.

Code: `server/src/domain/goalResults.ts` (log, finish, count), `path.ts` (numbers into milestones),
`app/src/components/GoalLog.tsx`, `MilestoneSheet.tsx`, `app/src/app/path/setup.tsx`.

Needs `supabase/migrations/20261231000000_goal_results.sql`. Until it's run, paths work as before and the log is hidden.
