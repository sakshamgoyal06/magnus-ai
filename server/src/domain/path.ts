import { randomUUID } from "node:crypto";
import type { Db } from "../db/db.js";
import { doneRecurring, reopenRecurring, type Weekday } from "./comebacks.js";
import { closeGoal, setFocus, upsertGoal, type Goal } from "./goals.js";
import { createItem, getItem, softDelete } from "./items.js";
import { readHealthSummary } from "./health.js";
import { modeDays } from "./modes.js";
import { momentTitle } from "./moments.js";
import {
  ASK_AFTER, ASK_EVERY_DAYS, SMALL_AFTER, carryOn, currentMilestone, currentStep, doneOf, goOn, hardestDay, isMet, layOut, leftIn, missedInARow, nthGoalDay, pace, pushFrom, roomyDue, sessionsOf, sound, stateOf, strip, valueOf, weekdayOf,
  type Measure, type Milestone, type Offer, type PathState, type Step, type StripDay, type Tick, type Track, type TrackKind,
} from "./pathPlan.js";
import { cleanDays, WEEK, type Part } from "./rhythm.js";
import { createRoutine, stopRoutine, updateRoutine } from "./routines.js";
import { addDays, daysBetween, localDate } from "./time.js";
import type { Pillar, Progress } from "./types.js";

/**
 * A goal's path: milestones, small steps to the one they're on, and the promise they locked in.
 *
 * The daily step is not a new kind of thing. It is the goal's routine and its repeating item, whose title
 * becomes whatever step is next, so the reminder, Today, What now, the week check, vacation and sick modes
 * and Done from anywhere all work as they do for any routine. `syncPaths` keeps the two in step: a tick on
 * the routine becomes progress here, an undone one is taken back, and the title moves on.
 */

export interface Ctx { tz: string; now: Date }
export interface FailSafe { if: string; then: string }
export type ChangeKind = "later" | "fewer_days" | "more_days" | "smaller";
export const CHANGE_KINDS = ["later", "fewer_days", "more_days", "smaller"] as const;
export interface Change { on: string; kind: ChangeKind; reason: string | null; line: string }

export interface GoalPath {
  goal_id: string; status: "locked" | "done" | "stopped"; milestones: Milestone[]; routine_id: string | null; days: Weekday[];
  small: string | null; obstacle: FailSafe | null; witness: string | null; offer: Offer | null; changes: Change[];
  asked_on: string | null; lock_key: string | null; locked_on: string; finished_on: string | null; created_at: string;
  tracks: Track[]; by_workout: boolean;
}

/** Something they logged for the goal. */
export interface GoalLog {
  id: string; goal_id: string; kind: "log" | "finish"; track_id: string | null; day: string; amount: number | null; note: string | null; item_id: string | null;
  source: "you" | "chat" | "journal" | "health"; created_at: string; item_title?: string | null;
}
/** A finished (or half-finished) thing that belongs to the goal: a poem, a book. */
export interface GoalItem { id: string; track: string; title: string; notes: string | null; status: string; progress: Progress | null; on: string | null; goal_id: string | null }

export class PathError extends Error {}

let ready = false;
/** Before goal_paths.sql has been run, goals simply have no paths. */
export async function pathsReady(db: Db): Promise<boolean> {
  if (ready) return true;
  const [t] = await db.query<{ ok: boolean }>(`select to_regclass('public.goal_paths') is not null as ok`);
  return (ready = !!t?.ok);
}

let numbers = false;
/** Before goal_results.sql has been run, a path has steps and milestones but no numbers and no log. */
export async function resultsReady(db: Db): Promise<boolean> {
  if (numbers) return true;
  const [t] = await db.query<{ ok: boolean }>(`select to_regclass('public.goal_log') is not null as ok`);
  return (numbers = !!t?.ok);
}

// Read through to_jsonb, so a database without the newer columns answers with none instead of failing.
const COLS = `coalesce(to_jsonb(p) -> 'tracks', '[]'::jsonb) as tracks, coalesce((to_jsonb(p) ->> 'by_workout')::boolean, false) as by_workout,
  p.goal_id, p.status, p.milestones, p.routine_id, p.days, p.small, p.obstacle, p.witness, p.offer, p.changes, p.asked_on::text,
  p.lock_key, p.locked_on::text, p.finished_on::text, p.created_at`;

type Loaded = GoalPath & {
  goal: Goal; item_id: string | null; routine_on: boolean; routine_days: Weekday[] | null; routine_title: string | null;
  time: string | null; minutes: number | null; item_status: string | null; item_title: string | null; item_notes: string | null; remind_at: string | null;
};

async function load(db: Db, goalId: string | null, statuses: GoalPath["status"][]): Promise<Loaded[]> {
  return db.query<Loaded>(
    `select ${COLS}, to_jsonb(g) as goal, r.item_id, coalesce(r.status = 'active', false) as routine_on, r.days as routine_days, r.title as routine_title,
       r.time, r.minutes, i.status as item_status, i.title as item_title, i.notes as item_notes, i.remind_at
     from goal_paths p join goals g on g.id = p.goal_id
     left join routines r on r.id = p.routine_id left join items i on i.id = r.item_id and i.deleted_at is null
     where p.status = any($1) and ($2::uuid is null or p.goal_id = $2::uuid) order by p.created_at`,
    [statuses, goalId],
  );
}

const readLog = async (db: Db, ids: string[]): Promise<Map<string, Tick[]>> => {
  const rows = ids.length ? await db.query<Tick & { goal_id: string }>(
    `select goal_id, step_id, day::text, kind, source, title from path_log where goal_id = any($1::uuid[]) order by day, created_at`, [ids]) : [];
  const by = new Map<string, Tick[]>(ids.map((id) => [id, []]));
  for (const { goal_id, ...t } of rows) by.get(goal_id)!.push(t);
  return by;
};

/** The numbers behind a goal: what was logged, and the items on its lists. */
interface Facts { logs: GoalLog[]; items: GoalItem[]; counts: Record<string, number>; met: Set<string>; /** The table for logs is there. */ on: boolean }
const NO_FACTS: Facts = { on: false, logs: [], items: [], counts: {}, met: new Set() };

async function readFacts(db: Db, paths: Loaded[]): Promise<Map<string, Facts>> {
  const by = new Map<string, Facts>(paths.map((p) => [p.goal_id, NO_FACTS]));
  if (!paths.length || !(await resultsReady(db))) return by;
  const lists = [...new Set(paths.flatMap((p) => p.tracks.flatMap((t) => (t.kind === "count" && t.list ? [t.list] : []))))];
  const [logs, items] = await Promise.all([
    db.query<GoalLog>(
      `select l.id, l.goal_id, l.kind, l.track_id, l.day::text, l.amount, l.note, l.item_id, l.source, l.created_at, i.title as item_title
       from goal_log l left join items i on i.id = l.item_id
       where l.goal_id = any($1::uuid[]) and l.deleted_at is null order by l.day, l.created_at`, [paths.map((p) => p.goal_id)]),
    lists.length ? db.query<Omit<GoalItem, "track" | "on"> & { list: string; completed_at: string | null }>(
      `select id, list, title, notes, status, progress, goal_id, completed_at from items
       where list = any($1) and parent_id is null and deleted_at is null and status in ('done', 'doing') order by completed_at nulls last, created_at`, [lists]) : [],
  ]);
  for (const p of paths) {
    const mine = logs.filter((l) => l.goal_id === p.goal_id);
    const kept: GoalItem[] = [];
    const counts: Record<string, number> = {};
    for (const t of p.tracks.filter((x) => x.kind === "count" && x.list)) {
      // On that list, and this goal's: tied to it, or finished since the goal was made and tied to no other.
      const own = items.filter((i) => i.list === t.list && !t.skip.includes(i.id)
        && (i.goal_id === p.goal_id || (!i.goal_id && (i.status === "doing" || (!!i.completed_at && Date.parse(i.completed_at) >= Date.parse(p.goal.created_at))))));
      counts[t.id] = own.filter((i) => i.status === "done").length;
      kept.push(...own.map(({ list: _list, completed_at, ...i }) => ({ ...i, track: t.id, on: completed_at })));
    }
    by.set(p.goal_id, { on: true, logs: mine, items: kept, counts, met: new Set(p.milestones.filter((m) => !m.hold && isMet(m, p.tracks, mine, counts)).map((m) => m.id)) });
  }
  return by;
}

const missedNow = (p: Pick<GoalPath, "days" | "locked_on">, log: Tick[], today: string, off: Set<string>) =>
  log.some((l) => l.day === today) ? 0 : missedInARow(p.days, log, p.locked_on, today, off);

/** What the daily item should say, and what a tick on it counts for. */
function nextUp(p: GoalPath, goal: Goal, log: Tick[], today: string, off: Set<string>, met: Set<string>): { offer: Offer | null; title: string; notes: string } {
  const m = currentMilestone(p.milestones);
  const step = m && met.has(m.id) ? null : currentStep(m, log);
  const small = !!p.small && missedNow(p, log, today, off) >= SMALL_AFTER;
  const title = !m ? goal.title : !m.steps.length && !met.has(m.id) ? `Plan the next stretch: ${m.title}` : !step ? `Did you make it? ${m.title}` : small ? p.small! : step.title;
  const notes = [
    `For ${goal.title}${m ? `, towards: ${m.title}` : ""}`,
    step && small ? `The small one, to get going again. The whole step is: ${step.title}` : step && p.small ? `Bad day? The small one counts: ${p.small}` : null,
    p.obstacle ? `If ${p.obstacle.if}, then ${p.obstacle.then}` : null,
  ].filter(Boolean).join("\n");
  return { offer: step ? { stepId: step.id, small } : null, title: title.slice(0, 300), notes };
}

const offDays = (db: Db, paths: { locked_on: string }[], today: string, tz: string) =>
  paths.length ? modeDays(db, paths.reduce((a, p) => (p.locked_on < a ? p.locked_on : a), today), today, tz) : Promise.resolve(new Set<string>());

/**
 * Bring paths and their daily items in step. Cheap when nothing changed, and safe to run as often as needed.
 * The item carries the step for the day it next rings, so after two missed days tomorrow's reminder is the small one.
 */
export async function syncPaths(db: Db, ctx: Ctx, goalId: string | null = null): Promise<void> {
  if (!(await pathsReady(db))) return;
  const all = await load(db, goalId, ["locked"]);
  if (!all.length) return;
  const today = localDate(ctx.now, ctx.tz);
  for (const p of all.filter((x) => x.goal.status === "done" || x.goal.status === "dropped")) {
    // The goal was closed somewhere else (Goals, the Board, New Year): its daily step stops with it.
    if (p.routine_id && p.routine_on) await stopRoutine(db, p.routine_id);
    await db.query(`update goal_paths set status = $2, finished_on = case when $2 = 'done' then $3::date end, updated_at = now() where goal_id = $1`,
      [p.goal_id, p.goal.status === "done" ? "done" : "stopped", today]);
  }
  const open = all.filter((x) => x.goal.status === "focus" || x.goal.status === "waiting");
  if (!open.length) return;
  const ids = open.map((p) => p.goal_id);
  const [logs, facts, off, ticks] = await Promise.all([
    readLog(db, ids), readFacts(db, open), offDays(db, open, today, ctx.tz),
    db.query<{ goal_id: string; day: string }>(
      `select p.goal_id, l.day::text from goal_paths p join routine_log l on l.routine_id = p.routine_id
       where p.goal_id = any($1::uuid[]) and l.state = 'done' and l.day >= p.locked_on and l.created_at > p.created_at order by l.day`, [ids]),
  ]);
  for (const p of open) {
    let log = logs.get(p.goal_id)!;
    const mine = new Set(ticks.filter((t) => t.goal_id === p.goal_id).map((t) => t.day));
    let changed = false;
    for (const day of mine) {
      if (!p.offer || log.some((l) => l.day === day && l.source === "tick")) continue;
      const step = p.milestones.flatMap((m) => m.steps).find((s) => s.id === p.offer!.stepId);
      if (!step) continue;
      await db.query(
        `insert into path_log (goal_id, step_id, day, kind, source, title) values ($1, $2, $3, $4, 'tick', $5) on conflict do nothing`,
        [p.goal_id, step.id, day, p.offer.small ? "small" : "step", p.offer.small ? p.small ?? step.title : step.title],
      );
      changed = true;
    }
    // Undone from wherever it was ticked. Only recent days: older ticks are history whatever happens to the routine.
    for (const t of log.filter((l) => l.source === "tick" && l.day >= addDays(today, -1) && !mine.has(l.day))) {
      await db.query(`delete from path_log where goal_id = $1 and day = $2 and source = 'tick'`, [p.goal_id, t.day]);
      changed = true;
    }
    if (changed) log = (await readLog(db, [p.goal_id])).get(p.goal_id)!;
    const f = facts.get(p.goal_id)!;
    p.milestones = await moveByNumbers(db, p, log, f, today);
    // Days moved on the Routines screen are the path's days too.
    const days = p.routine_on && p.routine_days?.length ? cleanDays(p.routine_days) : cleanDays(p.days);
    const rings = p.remind_at ? localDate(new Date(p.remind_at), ctx.tz) : today;
    const next = nextUp({ ...p, days }, p.goal, log, rings > today ? rings : today, off, f.met);
    if (days.join() !== cleanDays(p.days).join() || next.offer?.stepId !== p.offer?.stepId || next.offer?.small !== p.offer?.small) {
      await db.query(`update goal_paths set days = $2, offer = $3::jsonb, updated_at = now() where goal_id = $1`, [p.goal_id, days, next.offer ? JSON.stringify(next.offer) : null]);
    }
    if (p.item_id && p.routine_on && (p.item_title !== next.title || p.item_notes !== next.notes || p.routine_title !== next.title)) {
      await db.query(`update items set title = $2, notes = $3, url = $4, updated_at = now() where id = $1`, [p.item_id, next.title, next.notes, `lifeos://path/${p.goal_id}`]);
      await db.query(`update routines set title = $2 where id = $1`, [p.routine_id, next.title]);
    }
  }
}

/**
 * What the numbers say: a milestone whose number is there is reached by itself, and one whose number went away
 * again (a poem reopened, a log removed) is open again. The last one always waits for their yes.
 */
async function moveByNumbers(db: Db, p: Loaded, log: Tick[], f: Facts, today: string): Promise<Milestone[]> {
  if (!p.tracks.length) return p.milestones;
  const last = p.milestones.length - 1;
  let ms = p.milestones;
  for (const [i, was] of p.milestones.entries()) {
    const reach = !was.reached_on && was.measure && f.met.has(was.id) && !was.hold && i < last;
    const reopen = was.reached_on && was.auto && !f.met.has(was.id);
    if (!reach && !reopen) continue;
    const next = reach ? opened(ms.map((m) => (m.id === was.id ? { ...m, reached_on: today, auto: true, moment_id: null } : m)), was)
      : ms.map((m) => (m.id === was.id ? { ...m, reached_on: null, auto: false, moment_id: null } : m));
    // Two screens syncing at once must not both mark it: only the one that finds it as it was does.
    const [mine] = await db.query(
      `update goal_paths set milestones = $2::jsonb, updated_at = now() where goal_id = $1
         and (milestones -> $3::int ->> 'id') = $4 and (milestones -> $3::int ->> 'reached_on') is not distinct from $5 returning goal_id`,
      [p.goal_id, JSON.stringify(next), i, was.id, was.reached_on]);
    if (!mine) return (await load(db, p.goal_id, ["locked"]))[0]?.milestones ?? ms;
    ms = next;
    if (reach) {
      const moment = await reachedMoment(db, p.goal, was.title, false);
      ms = ms.map((m) => (m.id === was.id ? { ...m, moment_id: moment } : m));
      await saveMilestones(db, p.goal_id, ms);
    } else if (was.moment_id) await softDelete(db, was.moment_id);
  }
  const cur = currentMilestone(ms);
  const more = cur && !f.met.has(cur.id) ? goOn(cur, log) : null;
  if (more) {
    ms = ms.map((m) => (m.id === more.id ? more : m));
    const due = nthGoalDay(p.days, today, leftIn(more, log));
    if (due > more.due) ms = pushFrom(ms, due);
    await saveMilestones(db, p.goal_id, ms);
    await stretchGoal(db, p.goal, ms);
  }
  // Goals, Week and the Board read "3 of 12 poems" from the goal itself.
  const main = p.tracks.find((t) => t.id === p.milestones[last]?.measure?.track) ?? null;
  if (main && main.kind !== "latest") {
    const now = valueOf(main, f.logs, f.counts[main.id] ?? 0) ?? 0, target = p.milestones[last]!.measure!.at;
    if (p.goal.current !== now || p.goal.target !== target || p.goal.unit !== main.unit) {
      await db.query(`update goals set current = $2, target = $3, unit = $4, updated_at = now() where id = $1`, [p.goal_id, now, target, main.unit]);
    }
  }
  return ms;
}

/** After a milestone is reached: the same practice carries on into the next one. */
function opened(ms: Milestone[], from: Milestone): Milestone[] {
  const next = currentMilestone(ms);
  if (!next || from.side || next.steps.length) return ms;
  const steps = carryOn(from, next, newId());
  return steps.length ? ms.map((m) => (m.id === next.id ? { ...m, steps } : m)) : ms;
}

/** Kept like any good moment, so it shows in the Journal and in the year's look back. */
const reachedMoment = async (db: Db, goal: Goal, title: string, finished: boolean) =>
  (await createItem(db, { type: "moment", title: momentTitle(finished ? `Done: ${goal.title}` : `Reached: ${title}`), notes: finished ? null : `For ${goal.title}`, pillar: goal.pillar, goalId: goal.id, source: "app" })).id;

/** After a tick or an undo on an item: only does anything when that item is a path's daily step. */
export async function syncPathOfItem(db: Db, itemId: string, ctx: Ctx): Promise<boolean> {
  if (!(await pathsReady(db))) return false;
  const [p] = await db.query<{ goal_id: string }>(
    `select p.goal_id from goal_paths p join routines r on r.id = p.routine_id where r.item_id = $1 and p.status = 'locked'`, [itemId]);
  if (!p) return false;
  await syncPaths(db, ctx, p.goal_id);
  return true;
}

// ---------------------------------------------------------------- what the app shows

export interface PathOption { kind: ChangeKind; title: string; line: string }
export interface PathView {
  goal: Pick<Goal, "id" | "title" | "pillar" | "why" | "measure" | "due_date" | "status">;
  status: GoalPath["status"]; state: PathState;
  days: Weekday[]; time: string | null; minutes: number | null; small: string | null; obstacle: FailSafe | null; witness: string | null;
  lockedOn: string; finishedOn: string | null; /** False: its reminder was stopped, so nothing rings. */ reminder: boolean; itemId: string | null;
  milestones: (Omit<Milestone, "steps"> & { steps: (Step & { done: number })[]; left: number; total: number; /** Its number is there. */ met: boolean; /** "1 of 3 poems" */ line: string | null })[];
  currentId: string | null;
  /** The step that's up: which go it is of how many, and its place in the milestone. */
  step: { id: string; title: string; minutes: number; go: number; times: number; nth: number; of: number } | null;
  today: {
    /** A goal day, and no mode has paused it. */
    isGoalDay: boolean; paused: boolean; nextDay: string | null;
    did: { title: string; kind: "step" | "small" }[];
    /** Two goal days missed in a row: the small one leads. */
    leadSmall: boolean; missed: number;
  };
  spare: number; lands: string | null; ask: "missed" | "late" | null; options: PathOption[];
  strip: StripDay[]; changes: Change[]; totals: { steps: number; small: number; days: number };
  /** False until goal_results.sql is run: nothing to log to. */
  canLog: boolean;
  byWorkout: boolean;
  tracks: (Track & { value: number | null; /** Where the goal needs it to be. */ target: number | null })[];
  /** Finished things that count, newest first, and the ones being worked on. */
  results: GoalItem[]; working: GoalItem[]; /** Not started on the same list, to pick from. */ waiting: { id: string; title: string; track: string }[];
  /** Day by day, newest first: what was done, what wasn't, and what they logged. */
  history: HistoryDay[];
}
export interface HistoryDay { day: string; state: StripDay; did: string[]; logs: GoalLog[]; finished: { id: string; title: string }[] }

/** "1 of 3 poems", "78.5 kg now, 75 to reach". */
export function measureLine(m: Pick<Milestone, "measure">, tracks: Track[], logs: GoalLog[], counts: Record<string, number>): string | null {
  const t = m.measure && tracks.find((x) => x.id === m.measure!.track);
  if (!t) return null;
  const v = valueOf(t, logs, counts[t.id] ?? 0), at = m.measure!.at;
  // "20 books", but "₹1,50,000".
  const goal = /^[₹$€£¥]$/.test(t.unit.trim()) ? `${t.unit.trim()}${big(at)}` : `${big(at)}${t.unit ? ` ${t.unit}` : ""}`;
  if (t.kind === "count" || t.kind === "total") return `${big(v ?? 0)} of ${goal}`;
  if (v == null) return `${goal} to reach, nothing logged yet`;
  return t.kind === "best" ? `best so far ${big(v)}, ${goal} to reach` : `now ${big(v)}, ${goal} to reach`;
}
const big = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const nice = (day: string, today?: string) =>
  `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}${today && today.slice(0, 4) !== day.slice(0, 4) ? ` ${day.slice(0, 4)}` : ""}`;
const DAY_LONG: Record<Weekday, string> = { mon: "Mondays", tue: "Tuesdays", wed: "Wednesdays", thu: "Thursdays", fri: "Fridays", sat: "Saturdays", sun: "Sundays" };

/** The free weekday furthest from the ones they have. */
function dayToAdd(days: Weekday[]): Weekday | null {
  const gap = (d: Weekday) => Math.min(...days.map((x) => { const n = Math.abs(WEEK.indexOf(x) - WEEK.indexOf(d)); return Math.min(n, 7 - n); }));
  return WEEK.filter((d) => !days.includes(d)).sort((a, b) => gap(b) - gap(a))[0] ?? null;
}

/** The ways to change the plan, each with where it leaves the date. The order puts the likeliest first. */
function optionsFor(p: GoalPath, log: Tick[], today: string, off: Set<string>, missed: number) {
  const m = currentMilestone(p.milestones);
  const step = currentStep(m, log);
  if (!m || !step) return { list: [] as PathOption[], days: {} as Partial<Record<ChangeKind, Weekday[]>>, due: {} as Partial<Record<ChangeKind, string>> };
  const from = log.some((l) => l.day === today) ? addDays(today, 1) : today;
  const left = leftIn(m, log);
  const later = roomyDue(left, p.days, from);
  // Moving the date only makes sense towards later: on plan already, it buys them a week.
  const laterDue = later > m.due ? later : addDays(m.due, 7);
  const drop = p.days.length > 2 ? hardestDay(p.days, log, p.locked_on, today, off) ?? p.days[p.days.length - 1]! : null;
  const add = p.days.length < 7 ? dayToAdd(p.days) : null;
  const fewer = drop ? p.days.filter((d) => d !== drop) : null;
  const more = add ? cleanDays([...p.days, add]) : null;
  const fewerDue = fewer ? [roomyDue(left, fewer, from), m.due].sort()[1]! : null;
  const list: PathOption[] = [
    { kind: "smaller", title: "Make the step smaller", line: `Split “${step.title}” into easier ones. The date moves only if it has to.` },
    ...(fewer ? [{ kind: "fewer_days" as const, title: `Let ${DAY_LONG[drop!]} go`, line: `${fewer.length} days a week. ${m.title} ${fewerDue! > m.due ? `moves to ${nice(fewerDue!, today)}` : `stays on ${nice(m.due, today)}`}.` }] : []),
    { kind: "later", title: "Move the date", line: `${m.title} moves from ${nice(m.due, today)} to ${nice(laterDue, today)}, and what follows moves with it.` },
    ...(more ? [{ kind: "more_days" as const, title: `Add ${DAY_LONG[add!]}`, line: `${more.length} days a week. At that pace you land on ${nice(nthGoalDay(more, from, left), today)}.` }] : []),
  ];
  // Behind while turning up means it needs time, not a softer plan.
  if (missed < ASK_AFTER) list.sort((a, b) => ["later", "more_days", "smaller", "fewer_days"].indexOf(a.kind) - ["later", "more_days", "smaller", "fewer_days"].indexOf(b.kind));
  return { list, days: { fewer_days: fewer ?? undefined, more_days: more ?? undefined }, due: { later: laterDue, fewer_days: fewerDue ?? undefined } };
}

const HISTORY = 28;
function historyOf(p: Loaded, log: Tick[], f: Facts, today: string, off: Set<string>, tz: string): HistoryDay[] {
  const states = strip(p.days, log, p.locked_on, today, off, HISTORY);
  const finished = f.items.filter((i) => i.status === "done" && i.on).map((i) => ({ id: i.id, title: i.title, day: localDate(new Date(i.on!), tz) }));
  return states.map((state, i): HistoryDay => {
    const day = addDays(today, i - HISTORY + 1);
    return {
      day, state, did: log.filter((l) => l.day === day).map((l) => l.title), logs: f.logs.filter((l) => l.kind === "log" && l.day === day),
      finished: finished.filter((x) => x.day === day).map(({ id, title }) => ({ id, title })),
    };
  }).filter((d) => d.day >= p.locked_on && (d.state !== "off" || d.logs.length || d.finished.length)).reverse();
}

function toView(p: Loaded, log: Tick[], today: string, off: Set<string>, f: Facts, waiting: PathView["waiting"], tz: string): PathView {
  const m = currentMilestone(p.milestones);
  const state = stateOf(p.milestones, log, f.met);
  const step = state === "step" ? currentStep(m, log) : null;
  const did = log.filter((l) => l.day === today);
  const missed = p.status === "locked" ? missedNow(p, log, today, off) : 0;
  const paused = p.item_status === "paused" || off.has(today);
  const { spare, lands } = m ? pace(m, p.days, log, today, off) : { spare: 0, lands: null };
  const quiet = !!p.asked_on && daysBetween(p.asked_on, today) < ASK_EVERY_DAYS;
  const ask = p.status !== "locked" || state !== "step" || paused || quiet ? null : missed >= ASK_AFTER ? "missed" as const : spare < 0 ? "late" as const : null;
  let nextDay: string | null = null;
  if (p.status === "locked") for (let i = 1; i <= 7 && !nextDay; i++) if (p.days.includes(weekdayOf(addDays(today, i)))) nextDay = addDays(today, i);
  const { id, title, pillar, why, measure, due_date, status } = p.goal;
  return {
    goal: { id, title, pillar, why, measure, due_date, status }, status: p.status, state,
    days: cleanDays(p.days), time: p.time, minutes: p.minutes, small: p.small, obstacle: p.obstacle, witness: p.witness,
    lockedOn: p.locked_on, finishedOn: p.finished_on, reminder: p.routine_on && p.item_status !== "dropped", itemId: p.item_id,
    milestones: p.milestones.map((x) => ({
      ...x, total: sessionsOf(x), left: x.reached_on ? 0 : leftIn(x, log), steps: x.steps.map((s) => ({ ...s, done: Math.min(s.times, doneOf(s.id, log)) })),
      met: f.met.has(x.id), line: measureLine(x, p.tracks, f.logs, f.counts),
    })),
    currentId: m?.id ?? null,
    step: m && step ? { id: step.id, title: step.title, minutes: step.minutes, go: doneOf(step.id, log) + 1, times: step.times, nth: m.steps.indexOf(step) + 1, of: m.steps.length } : null,
    today: {
      isGoalDay: p.days.includes(weekdayOf(today)) && !paused, paused, nextDay,
      did: did.map((l) => ({ title: l.title, kind: l.kind })), leadSmall: !!p.small && missed >= SMALL_AFTER, missed,
    },
    spare, lands, ask, options: p.status === "locked" ? optionsFor(p, log, today, off, missed).list : [],
    strip: strip(p.days, log, p.locked_on, today, off), changes: p.changes,
    totals: { steps: log.filter((l) => l.kind === "step").length, small: log.filter((l) => l.kind === "small").length, days: new Set(log.map((l) => l.day)).size },
    canLog: f.on, byWorkout: p.by_workout,
    tracks: p.tracks.map((t) => ({ ...t, value: valueOf(t, f.logs, f.counts[t.id] ?? 0), target: [...p.milestones].reverse().find((x) => x.measure?.track === t.id)?.measure!.at ?? null })),
    results: f.items.filter((i) => i.status === "done").reverse(), working: f.items.filter((i) => i.status === "doing"), waiting,
    history: historyOf(p, log, f, today, off, tz),
  };
}

/** What they could start on, from the lists their goals count: books they want to read. */
async function readWaiting(db: Db, paths: Loaded[]): Promise<{ id: string; title: string; list: string }[]> {
  const lists = [...new Set(paths.flatMap((p) => p.tracks.flatMap((t) => (t.kind === "count" && t.list && !WRITING.has(t.list) ? [t.list] : []))))];
  return lists.length ? db.query(`select id, title, list from items where list = any($1) and parent_id is null and deleted_at is null and status = 'active' order by updated_at desc limit 60`, [lists]) : [];
}
/** Lists of things they write themselves: what they log is a line of the piece they're on. */
export const WRITING = new Set(["poetry", "stories"]);
const forPath = (p: Loaded, rows: { id: string; title: string; list: string }[]) =>
  rows.flatMap((r) => { const t = p.tracks.find((x) => x.kind === "count" && x.list === r.list); return t ? [{ id: r.id, title: r.title, track: t.id }] : []; });

/** Every locked path, in step with today. */
export async function pathViews(db: Db, ctx: Ctx, opts: { sync?: boolean } = {}): Promise<PathView[]> {
  if (!(await pathsReady(db))) return [];
  if (opts.sync !== false) await syncPaths(db, ctx);
  const paths = (await load(db, null, ["locked"])).filter((p) => p.goal.status === "focus" || p.goal.status === "waiting");
  const today = localDate(ctx.now, ctx.tz);
  const [logs, off, facts, waiting] = await Promise.all([readLog(db, paths.map((p) => p.goal_id)), offDays(db, paths, today, ctx.tz), readFacts(db, paths), readWaiting(db, paths)]);
  return paths.map((p) => toView(p, logs.get(p.goal_id)!, today, off, facts.get(p.goal_id)!, forPath(p, waiting), ctx.tz));
}

async function one(db: Db, goalId: string, ctx: Ctx, statuses: GoalPath["status"][] = ["locked"]) {
  if (!(await pathsReady(db))) return null;
  await syncPaths(db, ctx, goalId);
  const [p] = await load(db, goalId, statuses);
  if (!p) return null;
  const today = localDate(ctx.now, ctx.tz);
  const [logs, off, facts] = await Promise.all([readLog(db, [goalId]), offDays(db, [p], today, ctx.tz), readFacts(db, [p])]);
  return { p, log: logs.get(goalId)!, off, today, facts: facts.get(goalId)! };
}

export async function pathView(db: Db, goalId: string, ctx: Ctx): Promise<PathView | null> {
  const x = await one(db, goalId, ctx, ["locked", "done", "stopped"]);
  return x ? toView(x.p, x.log, x.today, x.off, x.facts, forPath(x.p, await readWaiting(db, [x.p])), ctx.tz) : null;
}

export const must = async (db: Db, goalId: string, ctx: Ctx) => {
  const x = await one(db, goalId, ctx);
  if (!x) throw new PathError("This goal isn't locked in");
  return x;
};
const saveMilestones = (db: Db, goalId: string, ms: Milestone[]) =>
  db.query(`update goal_paths set milestones = $2::jsonb, updated_at = now() where goal_id = $1`, [goalId, JSON.stringify(ms)]);

// ---------------------------------------------------------------- locking in

export interface StepInput { id?: string | null; title: string; minutes: number; times: number }
export interface MilestoneInput { id?: string | null; title: string; proof?: string | null; sessions: number; steps?: StepInput[]; measure?: Measure | null; side?: boolean }
export interface TrackInput { id: string; kind: TrackKind; label: string; unit?: string | null; list?: string | null; from?: number | null; health?: "weight" | null }
export interface LockInput {
  lockKey: string;
  goal: { id?: string | null; pillar: Pillar; title: string; why?: string | null; measure?: string | null; due: string };
  milestones: MilestoneInput[]; days: Weekday[]; part?: Part | null; at?: string | null; minutes: number;
  small?: string | null; obstacle?: FailSafe | null; witness?: string | null;
  tracks?: TrackInput[]; byWorkout?: boolean;
}

const text = (s: string | null | undefined) => s?.replace(/\s+/g, " ").trim() || null;
const newId = () => randomUUID().slice(0, 8);
export const makeSteps = (xs: StepInput[] | undefined): Step[] => (xs ?? []).filter((s) => text(s.title)).map((s) => ({
  id: s.id || newId(), title: text(s.title)!, minutes: Math.max(1, Math.min(240, Math.round(s.minutes))), times: Math.max(1, Math.min(200, Math.round(s.times))),
}));
export const makeMilestones = (xs: MilestoneInput[]): Milestone[] => xs.filter((m) => text(m.title)).map((m) => ({
  id: m.id || newId(), title: text(m.title)!, proof: text(m.proof), due: "", sessions: Math.max(1, Math.min(400, Math.round(m.sessions))), steps: m.side ? [] : makeSteps(m.steps), reached_on: null,
  measure: m.measure ?? null, side: !!m.side,
}));
export const makeTracks = (xs: TrackInput[] | undefined, had: Track[] = []): Track[] => (xs ?? []).filter((t) => text(t.label) && (t.kind !== "count" || t.list)).slice(0, 4).map((t) => ({
  id: t.id, kind: t.kind, label: text(t.label)!, unit: text(t.unit) ?? "", list: t.kind === "count" ? t.list! : null, from: t.from ?? null, health: t.kind === "latest" ? t.health ?? null : null,
  skip: had.find((x) => x.id === t.id)?.skip ?? [],
}));

/** Lock a goal in: the goal, its dates, a real time in the week for its daily step, and the promise. */
export async function lockPath(db: Db, b: LockInput, ctx: Ctx): Promise<PathView> {
  if (!(await pathsReady(db))) throw new PathError("Paths aren't set up on the server yet. Run goal_paths.sql first.");
  const [again] = await db.query<{ goal_id: string }>(`select goal_id from goal_paths where lock_key = $1`, [b.lockKey]);
  if (again) return (await pathView(db, again.goal_id, ctx))!;
  const today = localDate(ctx.now, ctx.tz);
  const days = cleanDays(b.days);
  const tracks = (await resultsReady(db)) ? await startingWeight(db, makeTracks(b.tracks)) : [];
  const plan = sound(makeMilestones(b.milestones), tracks);
  if (!plan.length || !plan[0]!.steps.length || !days.length) throw new PathError("A path needs a milestone, a first step and at least one day");
  const fit = layOut(plan, days, today, b.goal.due);
  const due = [b.goal.due, fit.lands].sort()[1]!;

  let goal: Goal;
  if (b.goal.id) {
    const [row] = await db.query<Goal>(
      `update goals set pillar = $2, title = $3, why = $4, measure = $5, due_date = $6, updated_at = now() where id = $1 and status in ('focus','waiting') returning *`,
      [b.goal.id, b.goal.pillar, text(b.goal.title), text(b.goal.why), text(b.goal.measure), due]);
    if (!row) throw new PathError("That goal is closed or gone");
    goal = row;
  } else {
    goal = await upsertGoal(db, { pillar: b.goal.pillar, title: text(b.goal.title)!, why: text(b.goal.why), measure: text(b.goal.measure), due_date: due });
  }

  // The steady action the goal already had (from the New Year journey) becomes the daily step: same reminder, not a second one.
  const [old] = await db.query<{ id: string }>(
    `select r.id from routines r join goals g on g.id = r.goal_id where r.goal_id = $1 and r.status = 'active' and r.kind = 'routine'
     order by (r.id = (select routine_id from goal_paths where goal_id = $1)) desc nulls last, (r.item_id::text = g.habit->>'item_id') desc nulls last, r.created_at limit 1`, [goal.id]);
  const first = plan[0]!.steps[0]!;
  const when = { days, part: b.part ?? undefined, at: b.at ?? undefined, minutes: Math.round(b.minutes) };
  const routine = old
    ? (await updateRoutine(db, old.id, { ...when, title: first.title, pillar: goal.pillar, remind: true }, ctx))!
    : await createRoutine(db, { ...when, title: first.title, pillar: goal.pillar, goalId: goal.id }, ctx);

  const small = text(b.small);
  const obstacle = text(b.obstacle?.if) && text(b.obstacle?.then) ? { if: text(b.obstacle!.if)!, then: text(b.obstacle!.then)! } : null;
  await db.query(`delete from path_log where goal_id = $1`, [goal.id]);
  await db.query(
    `insert into goal_paths (goal_id, status, milestones, routine_id, days, small, obstacle, witness, lock_key, locked_on)
     values ($1, 'locked', $2::jsonb, $3, $4, $5, $6::jsonb, $7, $8, $9)
     on conflict (goal_id) do update set status = 'locked', milestones = excluded.milestones, routine_id = excluded.routine_id, days = excluded.days, small = excluded.small,
       obstacle = excluded.obstacle, witness = excluded.witness, lock_key = excluded.lock_key, locked_on = excluded.locked_on, offer = null, changes = '[]'::jsonb,
       asked_on = null, finished_on = null, created_at = clock_timestamp(), updated_at = now()`,
    [goal.id, JSON.stringify(fit.milestones), routine.id, routine.days, small, obstacle ? JSON.stringify(obstacle) : null, text(b.witness), b.lockKey, today],
  );
  if (await resultsReady(db)) {
    await db.query(`delete from goal_log where goal_id = $1`, [goal.id]);
    await db.query(`update goal_paths set tracks = $2::jsonb, by_workout = $3 where goal_id = $1`, [goal.id, JSON.stringify(tracks), !!b.byWorkout]);
  }
  // Older screens, the goal check and Minimum viable days read these from the goal itself.
  await db.query(
    `update goals set milestones = $2::jsonb, minimum = $3, fail_safe = $4::jsonb, habit = $5::jsonb where id = $1`,
    [goal.id, JSON.stringify(plan.map((m) => m.title)), small, obstacle ? JSON.stringify(obstacle) : null,
      JSON.stringify({ action: first.title, every: "week", on: routine.days, time: routine.time, item_id: routine.item_id })],
  );
  // It leads its pillar, unless another locked goal already does.
  const [rival] = await db.query(`select 1 from goal_paths p join goals g on g.id = p.goal_id where p.status = 'locked' and g.status = 'focus' and g.pillar = $1 and g.id <> $2`, [goal.pillar, goal.id]);
  if (!rival) await setFocus(db, goal.id);
  return (await pathView(db, goal.id, ctx))!;
}

/** A weight goal starts from the latest weigh-in in Magnus Health, unless they said where they are. */
async function startingWeight(db: Db, tracks: Track[]): Promise<Track[]> {
  if (!tracks.some((t) => t.health === "weight" && t.from == null)) return tracks;
  const kg = (await readHealthSummary(db))?.summary?.body?.latest?.weightKg ?? null;
  return tracks.map((t) => (t.health === "weight" && t.from == null ? { ...t, from: kg } : t));
}

/** Its reminder was stopped from another screen: bring it back as it was. */
export async function restartPath(db: Db, goalId: string, ctx: Ctx): Promise<PathView> {
  const { p } = await must(db, goalId, ctx);
  if (p.item_id) await db.query(`update items set status = 'active', updated_at = now() where id = $1 and status in ('dropped', 'done')`, [p.item_id]);
  const back = p.routine_id ? await updateRoutine(db, p.routine_id, { days: p.days, remind: true }, ctx) : null;
  if (!back) {
    const made = await createRoutine(db, { title: p.goal.title, pillar: p.goal.pillar, goalId, days: p.days }, ctx);
    await db.query(`update goal_paths set routine_id = $2 where goal_id = $1`, [goalId, made.id]);
  }
  return (await pathView(db, goalId, ctx))!;
}

// ---------------------------------------------------------------- the daily step

/** Did the step, did the small one, or (null) take today's back. A second one the same day, or one on a day off, is a bonus. */
export async function tickPath(db: Db, goalId: string, kind: "step" | "small" | null, ctx: Ctx, from: { /** The day it was tapped; it may reach us later, from a phone that was offline. */ day?: string; /** Ticks the phone already saw that day, so the same tap sent twice counts once. */ had?: number } = {}): Promise<PathView> {
  const { p, log, today, facts } = await must(db, goalId, ctx);
  const day = from.day && from.day < today && from.day >= addDays(today, -7) && from.day >= p.locked_on ? from.day : today;
  if (kind !== null && from.had !== undefined && log.filter((l) => l.day === day).length > from.had) return (await pathView(db, goalId, ctx))!;
  if (kind === null) {
    const [extra] = await db.query<{ id: string }>(`select id from path_log where goal_id = $1 and day = $2 and source = 'extra' order by created_at desc limit 1`, [goalId, day]);
    if (extra) await db.query(`delete from path_log where id = $1`, [extra.id]);
    else if (day === today && p.item_id && log.some((l) => l.day === today)) await reopenRecurring(db, p.item_id, ctx.now);
    return (await pathView(db, goalId, ctx))!;
  }
  const step = stateOf(p.milestones, log, facts.met) === "step" ? currentStep(currentMilestone(p.milestones), log) : null;
  if (!step) throw new PathError("There's no step to do right now");
  const small = kind === "small";
  if (small && !p.small) throw new PathError("This path has no small version");
  const item = p.item_id && p.routine_on ? await getItem(db, p.item_id) : null;
  const due = !!item?.remind_at && localDate(new Date(item.remind_at), ctx.tz) <= today;
  if (day === today && due && !log.some((l) => l.day === today)) {
    await db.query(`update goal_paths set offer = $2::jsonb where goal_id = $1`, [goalId, JSON.stringify({ stepId: step.id, small })]);
    await doneRecurring(db, item!.id, ctx.now);
  } else {
    await db.query(`insert into path_log (goal_id, step_id, day, kind, source, title) values ($1, $2, $3, $4, 'extra', $5)`,
      [goalId, step.id, day, small ? "small" : "step", small ? p.small : step.title]);
  }
  return (await pathView(db, goalId, ctx))!;
}

// ---------------------------------------------------------------- milestones

/** The milestone is true. The next one opens and waits for its steps; after the last one the goal is done. */
export async function reachMilestone(db: Db, goalId: string, ctx: Ctx, milestoneId?: string): Promise<{ path: PathView; finished: boolean }> {
  // The same yes sent twice (a flaky connection) must not tick off the milestone after it.
  const seen = milestoneId ? await pathView(db, goalId, ctx) : null;
  if (seen?.milestones.some((m) => m.id === milestoneId && m.reached_on)) return { path: seen, finished: seen.status === "done" };
  const { p, today } = await must(db, goalId, ctx);
  // One that runs alongside can be true at any time; the others go in order.
  const m = p.milestones.find((x) => x.id === milestoneId && x.side && !x.reached_on) ?? currentMilestone(p.milestones);
  if (!m) throw new PathError("Every milestone is already reached");
  const ms = opened(p.milestones.map((x) => (x.id === m.id ? { ...x, reached_on: today, auto: false, hold: false } : x)), m);
  const finished = !currentMilestone(ms);
  const moment = await reachedMoment(db, p.goal, m.title, finished);
  await saveMilestones(db, goalId, ms.map((x) => (x.id === m.id ? { ...x, moment_id: moment } : x)));
  if (finished) await closeGoal(db, goalId, "done");
  return { path: (await pathView(db, goalId, ctx))!, finished };
}

/** "Not yet": open the milestone again. A number that said otherwise no longer decides for it. */
export async function reopenMilestone(db: Db, goalId: string, milestoneId: string, ctx: Ctx): Promise<PathView> {
  const { p } = await must(db, goalId, ctx);
  const m = p.milestones.find((x) => x.id === milestoneId);
  if (!m) throw new PathError("That milestone isn't there any more");
  await saveMilestones(db, goalId, p.milestones.map((x) => (x.id === m.id ? { ...x, reached_on: null, auto: false, hold: true, moment_id: null } : x)));
  if (m.moment_id) await softDelete(db, m.moment_id);
  return (await pathView(db, goalId, ctx))!;
}

/** The milestones still ahead, reworded, reordered, measured another way. Reached ones stay as they are. */
export async function setMilestones(db: Db, goalId: string, b: { milestones: MilestoneInput[]; tracks?: TrackInput[]; measure?: string | null; byWorkout?: boolean }, ctx: Ctx): Promise<PathView> {
  const { p, today } = await must(db, goalId, ctx);
  const ok = await resultsReady(db);
  const tracks = ok && b.tracks ? makeTracks(b.tracks, p.tracks) : p.tracks;
  const reached = p.milestones.filter((m) => m.reached_on);
  const ahead = makeMilestones(b.milestones.filter((m) => !reached.some((r) => r.id === m.id))).map((m) => {
    const was = p.milestones.find((x) => x.id === m.id);
    return { ...m, steps: m.side ? [] : m.steps.length ? m.steps : was?.steps ?? [], hold: !!was?.hold && was.measure?.at === m.measure?.at };
  });
  const all = sound([...reached, ...ahead], tracks);
  if (!currentMilestone(all)) throw new PathError("Keep at least one milestone ahead");
  const fit = layOut(all.filter((m) => !m.reached_on), p.days, today, p.goal.due_date ?? today);
  const ms = [...all.filter((m) => m.reached_on), ...fit.milestones];
  await saveMilestones(db, goalId, ms);
  if (ok) await db.query(`update goal_paths set tracks = $2::jsonb, by_workout = $3 where goal_id = $1`, [goalId, JSON.stringify(tracks), b.byWorkout ?? p.by_workout]);
  await db.query(`update goals set milestones = $2::jsonb, measure = case when $3 then $4 else measure end, updated_at = now() where id = $1`,
    [goalId, JSON.stringify(ms.map((m) => m.title)), b.measure !== undefined, text(b.measure)]);
  await stretchGoal(db, p.goal, ms);
  return (await pathView(db, goalId, ctx))!;
}

/** The steps to the milestone they're on: the next stretch, a rewording, or a few more because it isn't there yet. */
export async function setSteps(db: Db, goalId: string, steps: StepInput[], ctx: Ctx): Promise<PathView> {
  const { p, log, today } = await must(db, goalId, ctx);
  const m = currentMilestone(p.milestones);
  if (!m) throw new PathError("Every milestone is already reached");
  // A step they've already put work into can't vanish from the count.
  const next = makeSteps(steps);
  const kept = m.steps.filter((s) => doneOf(s.id, log) > 0 && !next.some((n) => n.id === s.id)).map((s) => ({ ...s, times: doneOf(s.id, log) }));
  const all = [...kept, ...next];
  if (!all.length) throw new PathError("Add at least one step");
  const opening = !m.steps.length;
  let ms = p.milestones.map((x) => (x.id === m.id ? { ...x, steps: all } : x));
  if (opening) {
    // A new stretch: every date ahead is set again from where they really are.
    const ahead = layOut(ms.filter((x) => !x.reached_on), p.days, today, p.goal.due_date ?? m.due);
    ms = [...ms.filter((x) => x.reached_on), ...ahead.milestones];
  } else {
    const cur = currentMilestone(ms)!;
    const from = log.some((l) => l.day === today) ? addDays(today, 1) : today;
    const need = nthGoalDay(p.days, from, leftIn(cur, log));
    if (need > cur.due) ms = pushFrom(ms, need);
  }
  await saveMilestones(db, goalId, ms);
  await stretchGoal(db, p.goal, ms);
  return (await pathView(db, goalId, ctx))!;
}

/** The goal's own date is never earlier than its last milestone's. */
async function stretchGoal(db: Db, goal: Goal, ms: Milestone[]) {
  const last = ms[ms.length - 1]?.due;
  if (last && (!goal.due_date || last > goal.due_date)) await db.query(`update goals set due_date = $2, updated_at = now() where id = $1`, [goal.id, last]);
}

// ---------------------------------------------------------------- changing a locked plan

/** Without Magnus: the same work in halves. */
export const halved = (s: Step, left: number): StepInput[] => [{ title: `${s.title} (half of it)`, minutes: Math.max(5, Math.ceil(s.minutes / 2)), times: left * 2 }];

/**
 * Change a locked plan. It's allowed, on purpose and out in the open: one of four moves, with the reason
 * kept, so the promise bends instead of quietly breaking.
 */
export async function changePath(db: Db, goalId: string, c: { kind: ChangeKind; reason?: string | null; steps?: StepInput[]; /** Changes the phone already knew of: the same one sent twice happens once. */ had?: number }, ctx: Ctx): Promise<PathView> {
  const { p, log, off, today } = await must(db, goalId, ctx);
  if (c.had !== undefined && p.changes.length > c.had) return (await pathView(db, goalId, ctx))!;
  const { list, days, due } = optionsFor(p, log, today, off, missedNow(p, log, today, off));
  const option = list.find((o) => o.kind === c.kind);
  if (!option) throw new PathError("That change doesn't fit right now");
  const m = currentMilestone(p.milestones)!;
  let ms = p.milestones;
  if (c.kind === "smaller") {
    const step = currentStep(m, log)!;
    const did = doneOf(step.id, log);
    const smaller = makeSteps((c.steps?.length ? c.steps : halved(step, step.times - did)).map((s) => ({ ...s, id: null })));
    ms = ms.map((x) => (x.id !== m.id ? x : { ...x, steps: x.steps.flatMap((s) => (s.id !== step.id ? [s] : [...(did ? [{ ...s, times: did }] : []), ...smaller])) }));
    const from = log.some((l) => l.day === today) ? addDays(today, 1) : today;
    // With slack: a softer plan that has to go perfectly isn't softer.
    const need = roomyDue(leftIn(currentMilestone(ms)!, log), p.days, from);
    if (need > m.due) ms = pushFrom(ms, need);
  }
  if (due[c.kind]) ms = pushFrom(ms, due[c.kind]!);
  await saveMilestones(db, goalId, ms);
  await stretchGoal(db, p.goal, ms);
  if (days[c.kind]) {
    await db.query(`update goal_paths set days = $2 where goal_id = $1`, [goalId, days[c.kind]]);
    if (p.routine_id && p.routine_on) await updateRoutine(db, p.routine_id, { days: days[c.kind] }, ctx);
  }
  await db.query(`update goal_paths set changes = changes || $2::jsonb, asked_on = $3, updated_at = now() where goal_id = $1`,
    [goalId, JSON.stringify([{ on: today, kind: c.kind, reason: text(c.reason), line: `${option.title}. ${option.line}` }]), today]);
  return (await pathView(db, goalId, ctx))!;
}

/** "Keep the plan": don't ask again for a week. */
export async function keepPlan(db: Db, goalId: string, ctx: Ctx): Promise<PathView> {
  const { today } = await must(db, goalId, ctx);
  await db.query(`update goal_paths set asked_on = $2, updated_at = now() where goal_id = $1`, [goalId, today]);
  return (await pathView(db, goalId, ctx))!;
}

// ---------------------------------------------------------------- goals from before

/** Focus goals with no path yet, with the days and time they already keep, so a plan can be drafted for each without asking. */
export interface ToSetUp { goal: Pick<Goal, "id" | "title" | "pillar" | "why" | "measure" | "due_date">; action: string | null; days: Weekday[]; time: string | null; minutes: number }
export async function goalsToSetUp(db: Db): Promise<ToSetUp[]> {
  if (!(await pathsReady(db))) return [];
  const rows = await db.query<{ goal: Goal & { habit?: { action?: string } | null }; days: Weekday[] | null; time: string | null; minutes: number | null; title: string | null }>(
    `select to_jsonb(g) as goal, r.days, r.time, r.minutes, r.title from goals g
     left join lateral (select * from routines r where r.goal_id = g.id and r.status = 'active' and r.kind = 'routine' order by r.created_at limit 1) r on true
     where g.status = 'focus' and not exists (select 1 from goal_paths p where p.goal_id = g.id and p.status = 'locked') order by g.created_at`);
  return rows.map(({ goal: { id, title, pillar, why, measure, due_date, habit }, ...r }) => ({
    goal: { id, title, pillar, why, measure, due_date }, action: habit?.action ?? r.title, days: r.days?.length ? cleanDays(r.days) : ["mon", "tue", "wed", "thu", "fri"], time: r.time, minutes: r.minutes ?? 30,
  }));
}

// ---------------------------------------------------------------- for Magnus

/** One goal's path as a line or two for chat and the goal check. */
export function describePath(v: PathView): string {
  const i = v.milestones.findIndex((m) => m.id === v.currentId);
  const m = v.milestones[i];
  if (!m) return "every milestone reached";
  const now = v.state === "check" ? "every step is done; waiting for them to say if the milestone is true"
    : v.state === "plan" ? "the next stretch has no steps yet (they plan it on the goal's page)"
    : `step now: ${v.step!.title}${v.step!.times > 1 ? ` (go ${v.step!.go} of ${v.step!.times})` : ""}, ${m.left} goes left, ${v.spare < 0 ? `${-v.spare} days short` : `${v.spare} spare days`}`;
  const nums = v.tracks.map((t) => `${t.label}: ${t.value ?? "nothing yet"}${t.target != null ? ` of ${t.target}` : ""} ${t.unit}${t.kind === "count" ? "" : ` (track ${t.id})`}`.trim());
  const side = v.milestones.filter((x) => x.side && !x.reached_on).map((x) => `${x.title}${x.line ? ` (${x.line})` : ""}`);
  const today = v.today.paused ? "paused by a mode" : v.today.did.length ? `done today: ${v.today.did.map((d) => d.title).join("; ")}` : v.today.isGoalDay ? "not done yet today" : "today is a day off for it";
  return `locked in: milestone ${i + 1} of ${v.milestones.length}, "${m.title}"${m.line ? ` (${m.line})` : ""} by ${m.due}; ${now}; ${today}${nums.length ? `; numbers: ${nums.join(", ")}` : ""}${side.length ? `; alongside: ${side.join(", ")}` : ""}${v.working.length ? `; working on: ${v.working.slice(-3).map((w) => w.title).join(", ")}` : ""}${v.today.missed ? `; ${v.today.missed} goal days missed in a row` : ""}${v.small ? `; small version for a bad day: ${v.small}` : ""}${v.obstacle ? `; their plan: if ${v.obstacle.if}, then ${v.obstacle.then}` : ""}`;
}

/** What a path's item was done as on a day, by item: its own title has already moved on to the next step. */
export async function doneAs(db: Db, from: string, to = from): Promise<Map<string, { day: string; title: string }[]>> {
  const by = new Map<string, { day: string; title: string }[]>();
  if (!(await pathsReady(db))) return by;
  const rows = await db.query<{ item_id: string; day: string; title: string }>(
    `select r.item_id, l.day::text, l.title from path_log l join goal_paths p on p.goal_id = l.goal_id join routines r on r.id = p.routine_id
     where l.day between $1::date and $2::date and r.item_id is not null order by l.day, l.created_at`, [from, to]);
  for (const { item_id, ...x } of rows) by.set(item_id, [...(by.get(item_id) ?? []), x]);
  return by;
}
