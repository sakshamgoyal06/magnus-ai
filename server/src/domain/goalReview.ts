import type { Db } from "../db/db.js";
import { recordUsage } from "./usage.js";
import { describeHealth, readHealthSummary, type HealthSummary } from "./health.js";
import { activeMode, MODE_RULES, type Mode } from "./modes.js";
import { describeProfile, listProfile } from "./profile.js";
import { zonedInstant } from "./comebacks.js";
import { describePath, doneAs, pathViews } from "./path.js";
import { addDays, daysBetween, localDate } from "./time.js";
import { MODE_KINDS, type Pillar } from "./types.js";

/**
 * Goal check. Every few days (LIFEOS_REVIEW_EVERY_DAYS, default 3) Magnus reads the person's goals
 * and what they told him about themselves next to what actually happened: tasks made and done,
 * their schedule, focus time, journal, moments and chat. He says what isn't lining up with the
 * goals, and for a goal with no next step he suggests a few or asks for one.
 *
 * What counts as movement is wider than tasks: ticks on a goal's habit (routine_log), what they are
 * reading or watching and how far they got, and training and weight from the health app.
 *
 * Code gathers the facts and flags the obvious gaps (a goal with no next step, a non-negotiable
 * nobody tracks, a pillar with no activity); the model only reads them and writes the message.
 */

export const DEFAULT_REVIEW_EVERY_DAYS = 3;
/** The person's local hour after which a due goal check runs (and before which it waits). */
export const REVIEW_FROM_HOUR = 9;
export const REVIEW_UNTIL_HOUR = 21;

const ACTIONABLE = ["todo", "reminder", "event", "follow_up", "waiting_on"];

/** A repeating routine and the days it was ticked or let go in the window. */
export interface HabitFacts { goal_id: string | null; pillar: string | null; title: string; repeats: string; time: string; since: string; done: string[]; skipped: string[] }

export interface GoalFacts {
  id: string; pillar: Pillar; title: string; status: string;
  why: string | null; measure: string | null; due_date: string | null;
  /** Open items linked to this goal: its next steps. */
  steps: { title: string; type: string; due_date: string | null }[];
  /** Open tasks in the same pillar not linked to any goal (may or may not serve it). */
  pillarOpen: { title: string; type: string; due_date: string | null }[];
  /** Locked in with a path: milestone, step and spare days, in a line. */
  path?: string | null;
}

export interface PillarActivity { created: number; done: number; focusMinutes: number; moments: string[] }

export interface ReviewInput {
  today: string;
  windowDays: number;
  name: string | null;
  northStar: string | null;
  /** Their own words from onboarding/Profile, as prompt lines. */
  profile: string;
  day: Record<string, string> | null;
  nonNegotiables: { title: string; when: string; pillar: string | null; seen: number }[];
  goals: GoalFacts[];
  activity: Record<Pillar, PillarActivity>;
  /** Events and reminders: the last window and the next 7 days. */
  habits: HabitFacts[];
  /** Books, series and the like they're part-way through, or finished in the window. */
  lists: { list: string; title: string; status: string; progress: string | null; touched: string }[];
  /** The health app's last days as plain lines, and the window's days they trained on or walked their step target. */
  health: string | null;
  healthActiveDays: number;
  schedule: { when: string; type: string; title: string; pillar: string | null }[];
  overdue: { title: string; due_date: string; pillar: string | null }[];
  journal: { day: string; mood: number | null; summary: string }[];
  threads: { title: string; kind: string; status: string; days: number }[];
  /** What they said to Magnus in the window, newest last. */
  said: string[];
  activeMode: string | null;
  lastReview: { run_on: string; headline: string } | null;
  /** Gaps code found for certain. The model must cover these. */
  flags: string[];
}

export interface ReviewOutput {
  headline: string;
  misaligned: { pillar: Pillar | null; goal_id: string | null; what: string; evidence: string; suggestion: string }[];
  next_steps: { goal_id: string; steps: string[]; ask: string | null }[];
  on_track: string[];
}

export interface Reviewer {
  review(input: ReviewInput): Promise<{ review: ReviewOutput | null; model?: string; usage?: { input: number; output: number; cacheRead: number } }>;
}

const PILLARS: Pillar[] = ["health", "wealth", "wisdom", "joy"];
const clip = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Words worth matching from a non-negotiable title ("Gym 4x a week" → ["gym", "week"]). */
function keywords(title: string): string[] {
  const stop = new Set(["the", "and", "for", "with", "every", "each", "day", "days", "times", "min", "mins", "minutes", "hour", "hours", "per", "a", "an", "to", "of", "at", "in", "on"]);
  return [...new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !stop.has(w) && !/^\d+x?$/.test(w)))];
}

/** Their own words, long enough to keep a whole day's entry: what they did is often in its last lines. */
const SAID_MAX = 900;

/** Routines with a tick box, and what happened to them since `from`. The tick lives in routine_log; the item itself forgets it when it moves on. */
async function readHabits(db: Db, from: string, timeZone: string): Promise<HabitFacts[]> {
  const rows = await db.query<{ id: string; item_id: string | null; goal_id: string | null; pillar: string | null; title: string; days: string[]; time: string; since: string }>(
    `select id, goal_id, item_id, pillar, title, days, time, (created_at at time zone $1)::date::text as since from routines
     where status = 'active' and kind = 'routine' order by goal_id nulls last, time limit 25`,
    [timeZone],
  );
  const log = await db.query<{ routine_id: string; day: string; state: string }>(
    `select routine_id, day::text, state from routine_log where day >= $1::date order by day`, [from],
  );
  // A locked goal's daily step is renamed as it moves on, so each done day says what was done that day.
  const as = await doneAs(db, from, "9999-12-31");
  return rows.map(({ id, item_id, days, ...r }) => {
    const mine = log.filter((l) => l.routine_id === id);
    const did = as.get(item_id ?? "");
    return {
      ...r, title: did ? `Daily step (up next: ${clip(r.title, 100)})` : clip(r.title, 120), repeats: days.length === 7 ? "every day" : days.join("/"),
      done: did ? did.map((x) => `${x.day} (${clip(x.title, 80)})`) : mine.filter((l) => l.state === "done").map((l) => l.day), skipped: mine.filter((l) => l.state === "skipped").map((l) => l.day),
    };
  });
}

/** What they're part-way through on their lists (a book on page 40), or finished since `from`. */
async function readLists(db: Db, from: string, timeZone: string): Promise<ReviewInput["lists"]> {
  const rows = await db.query<{ list: string; title: string; status: string; progress: Record<string, unknown> | null; touched: string }>(
    `select list, title, status, progress, (updated_at at time zone $2)::date::text as touched from items
     where deleted_at is null and type = 'list_item' and list is not null
       and (status = 'doing' or (status = 'done' and (completed_at at time zone $2)::date >= $1::date))
     order by updated_at desc limit 12`,
    [from, timeZone],
  );
  return rows.map((r) => {
    const { current, total, unit, stage } = r.progress ?? {};
    const at = current != null ? `at ${current}${total != null ? ` of ${total}` : ""}${typeof unit === "string" ? ` ${unit}` : ""}` : null;
    return { ...r, title: clip(r.title, 120), progress: [at, typeof stage === "string" ? stage : null].filter(Boolean).join(", ") || null };
  });
}

/** Days since `from` with a workout, an activity or their step target met. */
function activeHealthDays(s: HealthSummary | null, from: string): number {
  const target = s?.targets?.steps;
  return (s?.days ?? []).filter((d) => d.date >= from
    && (!!d.workouts?.length || !!d.activities?.length || (!!target && (d.readings?.steps ?? 0) >= target))).length;
}

export async function gatherReview(db: Db, opts: { today: string; timeZone: string; windowDays: number }): Promise<ReviewInput> {
  const { today, timeZone } = opts;
  // The check runs in the morning, so today has barely begun: the window is the full days before it,
  // plus today so far. (Counting today as one of them left the last check's own day in no check at all.)
  const from = addDays(today, -opts.windowDays);

  const goalsRows = await db.query<{ id: string; pillar: Pillar; title: string; status: string; why: string | null; measure: string | null; due_date: string | null }>(
    `select id, pillar, title, status, why, measure, due_date::text from goals where status in ('focus','waiting')
     order by (status = 'focus') desc, updated_at desc limit 12`,
  );
  const open = await db.query<{ title: string; type: string; due_date: string | null; pillar: Pillar | null; goal_id: string | null }>(
    `select title, type, due_date::text, pillar, goal_id from items
     where deleted_at is null and status in ('active','doing') and type = any($1::text[])
     order by coalesce(due_date, (event_start at time zone 'UTC')::date, (remind_at at time zone 'UTC')::date) nulls last, created_at desc
     limit 200`,
    [ACTIONABLE],
  );
  const paths = await pathViews(db, { tz: timeZone, now: zonedInstant(today, "12:00", timeZone) });
  const goals: GoalFacts[] = goalsRows.map((g) => ({
    ...g, path: paths.filter((p) => p.goal.id === g.id).map(describePath)[0] ?? null,
    steps: open.filter((i) => i.goal_id === g.id).slice(0, 6).map(({ title, type, due_date }) => ({ title, type, due_date })),
    pillarOpen: open.filter((i) => !i.goal_id && i.pillar === g.pillar).slice(0, 6).map(({ title, type, due_date }) => ({ title, type, due_date })),
  }));

  const activity = Object.fromEntries(PILLARS.map((p) => [p, { created: 0, done: 0, focusMinutes: 0, moments: [] as string[] }])) as Record<Pillar, PillarActivity>;
  const counts = await db.query<{ pillar: Pillar; created: number; done: number }>(
    `select pillar,
       count(*) filter (where (created_at at time zone $2)::date >= $1::date and type <> 'moment')::int as created,
       count(*) filter (where (completed_at at time zone $2)::date >= $1::date)::int as done
     from items where deleted_at is null and pillar is not null group by pillar`,
    [from, timeZone],
  );
  for (const c of counts) Object.assign(activity[c.pillar], { created: c.created, done: c.done });
  const focus = await db.query<{ pillar: Pillar; minutes: number }>(
    `select coalesce(f.pillar, i.pillar) as pillar, round(sum(f.actual_minutes))::int as minutes
     from focus_sessions f left join items i on i.id = f.item_id
     where f.kind = 'focus' and (f.started_at at time zone $2)::date >= $1::date and coalesce(f.pillar, i.pillar) is not null group by 1`,
    [from, timeZone],
  );
  for (const f of focus) activity[f.pillar].focusMinutes = f.minutes;
  const moments = await db.query<{ pillar: Pillar; title: string }>(
    `select pillar, title from items where deleted_at is null and type = 'moment' and pillar is not null
       and (created_at at time zone $2)::date >= $1::date order by created_at desc limit 40`,
    [from, timeZone],
  );
  for (const m of moments) if (activity[m.pillar].moments.length < 5) activity[m.pillar].moments.push(clip(m.title, 120));

  const habits = await readHabits(db, from, timeZone);
  const lists = await readLists(db, from, timeZone);
  const h = await readHealthSummary(db);
  const health = h ? describeHealth(h.summary, h.fetchedAt) : null;

  const sched = await db.query<{ at: string; type: string; title: string; pillar: string | null }>(
    `select coalesce(event_start, remind_at) as at, type, title, pillar from items
     where deleted_at is null and status <> 'dropped' and coalesce(event_start, remind_at) is not null
       and coalesce(event_start, remind_at) between $1::date - interval '1 day' and $2::date + interval '1 day'
     order by 1 limit 40`,
    [from, addDays(today, 7)],
  );
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  const schedule = sched
    .filter((s) => { const d = localDate(new Date(s.at), timeZone); return d >= from && d <= addDays(today, 7); })
    .map((s) => ({ when: fmt.format(new Date(s.at)), type: s.type, title: clip(s.title, 120), pillar: s.pillar }));

  const overdue = (await db.query<{ title: string; due_date: string; pillar: string | null }>(
    `select title, due_date::text, pillar from items where deleted_at is null and status in ('active','doing')
       and due_date < $1::date order by due_date limit 10`,
    [today],
  )).map((o) => ({ ...o, title: clip(o.title, 120) }));

  const journal = (await db.query<{ day: string; mood: number | null; summary: string }>(
    `select entry_date::text as day, mood, coalesce(original_text, transcript, summary) as summary
     from journal_entries where entry_date >= $1::date and kind <> 'mood' and coalesce(summary, original_text, transcript) is not null
     order by captured_at limit 15`,
    [from],
  )).map((j) => ({ ...j, summary: clip(j.summary, SAID_MAX) }));
  const threads = await db.query<{ title: string; kind: string; status: string; days: number }>(
    `select title, kind, status, ($1::date - first_seen)::int as days from journal_threads
     where merged_into is null and status <> 'solved' order by last_seen desc limit 8`,
    [today],
  );

  const caps = await db.query<{ text: string | null; transcript: string | null }>(
    `select text, transcript from captures where status = 'processed' and undone_at is null
       and (captured_at at time zone $2)::date >= $1::date order by captured_at desc limit 25`,
    [from, timeZone],
  );
  const said = caps.reverse().map((c) => clip([c.text, c.transcript].filter(Boolean).join(" "), SAID_MAX)).filter(Boolean);

  const [season] = await db.query<{ north_star: string | null; non_negotiables: { title: string; when: string; pillar?: string }[]; day: Record<string, string> }>(
    `select north_star, non_negotiables, day from seasons order by created_at desc limit 1`,
  );
  // A non-negotiable counts as tracked when its words show up in what was planned, done or said.
  const corpus = [
    ...open.map((i) => i.title),
    ...(await db.query<{ title: string }>(`select title from items where deleted_at is null and updated_at::date >= $1::date`, [from])).map((i) => i.title),
    ...said, ...journal.map((j) => j.summary),
  ].join("\n").toLowerCase();
  const nonNegotiables = (season?.non_negotiables ?? []).map((n) => {
    const words = keywords(n.title);
    const seen = words.length ? corpus.split("\n").filter((line) => words.some((w) => line.includes(w))).length : 0;
    return { title: n.title, when: n.when, pillar: n.pillar ?? null, seen };
  });

  // One that ended inside the window explains it as much as one that is still on.
  const modes = await modesSince(db, from, today, timeZone);
  const [me] = await db.query<{ name: string | null }>(`select name from users where id = lifeos_uid()`);
  const last = await latestReview(db);

  const input: ReviewInput = {
    today, windowDays: opts.windowDays, name: me?.name ?? null, northStar: season?.north_star ?? null,
    profile: describeProfile(await listProfile(db)), day: season?.day ?? null, nonNegotiables, goals, activity,
    habits, lists, health, healthActiveDays: activeHealthDays(h?.summary ?? null, from),
    schedule, overdue, journal, threads, said, activeMode: modes.length ? modes.map((m) => `${MODE_RULES[m.kind].label}, ${m.starts_on} to ${m.ends_on}`).join("; ") : null,
    lastReview: last ? { run_on: last.run_on, headline: last.review.headline } : null, flags: [],
  };
  // Days a mode paused most things: an empty stretch isn't a gap.
  const rested = modes.some((m) => MODE_RULES[m.kind].noGoalCheck);
  input.flags = findGaps(rested ? { ...input, nonNegotiables: [], activity: {} as never, overdue: [] } : input);
  return input;
}

/** The gaps code can see for certain. */
export function findGaps(r: Pick<ReviewInput, "goals" | "nonNegotiables" | "activity" | "windowDays" | "overdue" | "habits" | "healthActiveDays">): string[] {
  const flags: string[] = [];
  for (const g of r.goals) {
    if (!g.steps.length) {
      flags.push(`Goal "${g.title}" (${g.pillar}${g.status === "focus" ? ", focus" : ""}) has no next step linked to it` +
        (g.pillarOpen.length ? `; there are ${g.pillarOpen.length} open ${g.pillar} tasks that may or may not serve it.` : ` and no open ${g.pillar} tasks at all.`));
    }
  }
  for (const n of r.nonNegotiables) {
    if (!n.seen) flags.push(`Non-negotiable "${n.title}" (${n.when}) shows up nowhere in tasks, schedule, chat or journal in the last ${r.windowDays} days.`);
  }
  const goalPillars = new Set(r.goals.map((g) => g.pillar));
  for (const p of goalPillars) {
    const a = r.activity[p];
    const ticked = r.habits.some((h) => h.done.length && (h.pillar === p || r.goals.some((g) => g.id === h.goal_id && g.pillar === p)));
    const moved = ticked || (p === "health" && r.healthActiveDays > 0);
    if (a && !a.created && !a.done && !a.focusMinutes && !moved) flags.push(`Nothing was planned, done or focused on for ${p} in the last ${r.windowDays} days, though there is a ${p} goal.`);
  }
  if (r.overdue.length >= 3) flags.push(`${r.overdue.length} tasks are overdue.`);
  return flags;
}

/** The review as one plain message, for Chat and the Today card. */
export function reviewText(r: ReviewOutput, goals: { id: string; title: string }[]): string {
  const title = (id: string | null) => goals.find((g) => g.id === id)?.title;
  const out: string[] = [r.headline.trim()];
  if (r.misaligned.length) {
    out.push("", "Not lining up with your goals:");
    for (const m of r.misaligned) out.push(`• ${m.what.trim()} ${m.suggestion.trim()}`.trim());
  }
  if (r.next_steps.length) {
    out.push("", "Goals with no next step:");
    for (const n of r.next_steps) {
      const steps = n.steps.length ? ` Try: ${n.steps.map((s, i) => `${i + 1}) ${s.trim()}`).join(" ")}` : "";
      out.push(`• ${title(n.goal_id) ?? "A goal"}.${steps}${n.ask ? ` ${n.ask.trim()}` : ""}`);
    }
  }
  if (r.on_track.length) out.push("", `Going well: ${r.on_track.map((s) => s.trim()).join(" ")}`);
  out.push("", "Reply in Chat to talk it through, or say which steps to add and I'll make them todos.");
  return out.join("\n");
}

/** Keep only what refers to real goals, so nothing points at a goal that isn't there. */
export function cleanReview(r: ReviewOutput, goalIds: Set<string>): ReviewOutput {
  return {
    headline: clip(r.headline, 300) || "Here's how the last few days line up with your goals.",
    misaligned: r.misaligned.slice(0, 4).map((m) => ({ ...m, goal_id: m.goal_id && goalIds.has(m.goal_id) ? m.goal_id : null })),
    next_steps: r.next_steps.filter((n) => goalIds.has(n.goal_id)).slice(0, 4).map((n) => ({ ...n, steps: n.steps.slice(0, 3) })),
    on_track: r.on_track.slice(0, 2),
  };
}

export interface StoredReview { id: string; run_on: string; text: string; review: ReviewOutput; created_at: string; seen_at: string | null }

export async function reviewsReady(db: Db): Promise<boolean> {
  // Before the migration is applied the job quietly does nothing.
  const [t] = await db.query<{ ok: boolean }>(`select to_regclass('public.goal_reviews') is not null as ok`);
  return !!t?.ok;
}

export async function latestReview(db: Db): Promise<StoredReview | null> {
  if (!(await reviewsReady(db))) return null;
  const [r] = await db.query<StoredReview>(
    `select id, run_on::text, text, review, created_at, seen_at from goal_reviews order by created_at desc limit 1`,
  );
  return r ?? null;
}

const modesSince = (db: Db, from: string, today: string, tz: string) => db.query<Mode>(
  `select * from modes where starts_on <= $2 and ends_on >= $1 and (ended_at is null or (ended_at at time zone $3)::date >= starts_on) order by starts_on`, [from, today, tz],
);

/**
 * Due when there are goals and the last check was everyDays or more ago. On vacation, sick or in a low
 * mood there is none, and after it the goals get everyDays of ordinary life before the next one.
 */
export async function reviewDue(db: Db, today: string, everyDays: number): Promise<boolean> {
  if (!(await reviewsReady(db))) return false;
  const [g] = await db.query<{ n: number }>(`select count(*)::int as n from goals where status in ('focus','waiting')`);
  if (!g?.n) return false;
  const mode = await activeMode(db, today);
  if (mode && MODE_RULES[mode.kind].noGoalCheck) return false;
  const kinds = MODE_KINDS.filter((k) => MODE_RULES[k].noGoalCheck);
  const [off] = await db.query<{ n: number }>(
    `select count(*)::int as n from modes where kind = any($1) and starts_on <= $2 and ends_on <= $2 and ends_on > $2::date - $3::int
       and ended_at is not null and ended_at::date >= starts_on and ends_on > starts_on`, [kinds, today, everyDays],
  );
  if (off?.n) return false;
  const last = await latestReview(db);
  return !last || daysBetween(last.run_on, today) >= everyDays;
}

/** Run one goal check now and store it. Returns null when there's nothing to review or the model failed. */
export async function runGoalReview(
  db: Db, reviewer: Reviewer, opts: { today: string; timeZone: string; windowDays: number },
): Promise<StoredReview | null> {
  if (!(await reviewsReady(db))) return null;
  const input = await gatherReview(db, opts);
  if (!input.goals.length) return null;
  const out = await reviewer.review(input);
  await recordUsage(db, "goal_review", out.model, out.usage, opts.today);
  if (!out.review) return null;
  const review = cleanReview(out.review, new Set(input.goals.map((g) => g.id)));
  const text = reviewText(review, input.goals);
  const signals = {
    goals: input.goals.length, flags: input.flags.length, said: input.said.length, journal: input.journal.length,
    schedule: input.schedule.length, overdue: input.overdue.length,
  };
  const [row] = await db.query<StoredReview>(
    `insert into goal_reviews (run_on, text, review, signals, model) values ($1, $2, $3::jsonb, $4::jsonb, $5)
     returning id, run_on::text, text, review, created_at, seen_at`,
    [opts.today, text, JSON.stringify(review), JSON.stringify(signals), out.model ?? null],
  );
  // Also the one reflection card on Today, so it reaches people on the current app.
  // Shown from the start of the review's day (not the clock time the job ran), so a review is never hidden.
  await db.query(
    `insert into journal_reflections (kind, text, show_from) values ('goal_check', $1, least(now(), ($2::date)::timestamp at time zone $3))`,
    [text, opts.today, opts.timeZone],
  );
  return row;
}

/** Goal checks the app hasn't shown in Chat yet, oldest first. */
export async function unseenReviews(db: Db): Promise<StoredReview[]> {
  if (!(await reviewsReady(db))) return [];
  return db.query<StoredReview>(
    `select id, run_on::text, text, review, created_at, seen_at from goal_reviews where seen_at is null order by created_at limit 5`,
  );
}

export async function markReviewSeen(db: Db, id: string): Promise<boolean> {
  if (!(await reviewsReady(db))) return false;
  const r = await db.query(`update goal_reviews set seen_at = coalesce(seen_at, now()) where id = $1 returning id`, [id]);
  return r.length > 0;
}
