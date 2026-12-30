import type { Weekday } from "./comebacks.js";
import { cleanDays } from "./rhythm.js";
import { addDays, daysBetween } from "./time.js";

/**
 * The arithmetic of a goal's path, in plain code (no model, no database).
 *
 * A path is a queue of steps, not a calendar of tasks. Steps have no dates; only milestones do. A missed
 * day never becomes an overdue task: the same step is simply there next time, and one spare day is used up.
 * Spare days are the one number that says how it's going: the goal days left before the milestone, less the
 * steps left to do.
 */

export interface Step { id: string; title: string; minutes: number; /** How many goes it takes: "Read 20 pages" 12 times. */ times: number }
export interface Milestone {
  id: string; title: string; /** How they'll know it's true. */ proof: string | null; due: string;
  /** Goes it should take: the steps' own total once it has steps, an estimate before. */
  sessions: number; steps: Step[]; reached_on: string | null;
  /** The number that makes it true, on one of the goal's tracks. Missing: only they can say. */
  measure?: Measure | null;
  /** Runs alongside the others ("Money saved" while planning the trip): no steps of its own, never the one they're on. */
  side?: boolean;
  /** Their numbers reached it, so losing the number takes it back. */
  auto?: boolean;
  /** They said "not yet" to a number: only they can call it now. */
  hold?: boolean;
  /** The "Reached" moment made for it. */
  moment_id?: string | null;
}
/**
 * count: done items on a list (poems, books). best: the highest single log (rounds without stopping).
 * total: every log added up (money saved). latest: the last log (weight, monthly income).
 */
export type TrackKind = "count" | "best" | "total" | "latest";
export const TRACK_KINDS = ["count", "best", "total", "latest"] as const;
export interface Track {
  id: string; kind: TrackKind; label: string; unit: string; /** count only: the list's slug. */ list: string | null;
  /** Where they were before the path: 3 books already, 80 kg. */
  from: number | null; /** Weigh-ins from Magnus Health fill it in. */ health: "weight" | null;
  /** Items on the list that don't count for this goal. */ skip: string[];
}
export interface Measure { track: string; at: number }
export interface Amount { track_id: string | null; amount: number | null; day: string }
export interface Tick { step_id: string; day: string; kind: "step" | "small"; source: "tick" | "extra"; title: string }
export interface Offer { stepId: string; small: boolean }

/** Planned with this much slack, so an ordinary bad week doesn't break the plan. */
export const SLACK = 1.25;
/** More slack than this only puts things off: the plan lands early instead. */
export const MAX_SLACK = 1.5;
/** After this many goal days missed in a row, the small version leads. */
export const SMALL_AFTER = 2;
/** After this many, the plan is wrong, not the person: offer to change it. */
export const ASK_AFTER = 3;
/** "Keep the plan" holds for this long. */
export const ASK_EVERY_DAYS = 7;

const DAYS: Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
export const weekdayOf = (day: string): Weekday => DAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]!;

/** Goal days from `from` to `to`, both included. */
export function goalDays(days: Weekday[], from: string, to: string, off?: Set<string>): number {
  const span = daysBetween(from, to) + 1;
  if (span <= 0 || !days.length) return 0;
  let n = Math.floor(span / 7) * days.length;
  for (let i = 0; i < span % 7; i++) if (days.includes(weekdayOf(addDays(from, i)))) n++;
  for (const d of off ?? []) if (d >= from && d <= to && days.includes(weekdayOf(d))) n--;
  return n;
}

/** The day the nth goal day from `from` falls on (n of 1 can be `from` itself). */
export function nthGoalDay(days: Weekday[], from: string, n: number): string {
  if (n <= 0 || !days.length) return from;
  const weeks = Math.floor((n - 1) / days.length);
  let d = addDays(from, weeks * 7);
  let left = n - weeks * days.length;
  for (;;) {
    if (days.includes(weekdayOf(d)) && --left === 0) return d;
    d = addDays(d, 1);
  }
}

export const stepSessions = (steps: Step[]) => steps.reduce((s, x) => s + x.times, 0);
export const sessionsOf = (m: Milestone) => (m.side ? 0 : m.steps.length ? stepSessions(m.steps) : m.sessions);

/** Goes done at a step. The small version keeps the day, but doesn't move the step on. */
export const doneOf = (stepId: string, log: Tick[]) => log.filter((l) => l.step_id === stepId && l.kind === "step").length;
export const leftIn = (m: Milestone, log: Tick[]) => (m.steps.length ? m.steps.reduce((s, x) => s + Math.max(0, x.times - doneOf(x.id, log)), 0) : m.sessions);

export const currentMilestone = (ms: Milestone[]) => ms.find((m) => !m.reached_on && !m.side) ?? null;
export const currentStep = (m: Milestone | null, log: Tick[]) => m?.steps.find((s) => doneOf(s.id, log) < s.times) ?? null;

/** step: something to do. check: every step is done, is the milestone true? plan: the next stretch has no steps yet. */
export type PathState = "step" | "check" | "plan" | "finished";
export function stateOf(ms: Milestone[], log: Tick[], met: Set<string> = new Set()): PathState {
  const m = currentMilestone(ms);
  if (!m) return "finished";
  // The number is there: whatever steps are left, the question is whether they made it.
  if (met.has(m.id)) return "check";
  if (!m.steps.length) return "plan";
  return currentStep(m, log) ? "step" : "check";
}

/**
 * Goal days in a row, up to yesterday, with nothing done. Days a mode covered (vacation, sick) don't count.
 * The day they locked it in doesn't either: starting the same day is a bonus.
 */
export function missedInARow(days: Weekday[], log: Tick[], lockedOn: string, today: string, off: Set<string>): number {
  const did = new Set(log.map((l) => l.day));
  let n = 0;
  for (let d = addDays(today, -1); d > lockedOn && !did.has(d) && n < 30; d = addDays(d, -1)) {
    if (days.includes(weekdayOf(d)) && !off.has(d)) n++;
  }
  return n;
}

export interface Pace {
  /** Goal days left before the milestone's date, less the goes left. Below zero: it won't make it. */
  spare: number; left: number; /** The day it lands if every goal day from here is used. */ lands: string;
}
export function pace(m: Milestone, days: Weekday[], log: Tick[], today: string, off: Set<string>): Pace {
  const from = log.some((l) => l.day === today) ? addDays(today, 1) : today;
  const left = leftIn(m, log);
  return { left, spare: goalDays(days, from, m.due, off) - left, lands: left ? nthGoalDay(days, from, left) : today };
}

export interface Fit {
  milestones: Milestone[]; /** The last milestone's date. */ lands: string;
  /** False: at this pace it lands after the date they asked for. */ fits: boolean;
  /** Goal days there are, and goes it needs. */ available: number; needed: number;
  /** The fewest days a week that make the date, when these don't. Null: not even every day does. */ needDays: number | null;
}
/** Give each milestone its date: in proportion to its work, with slack, never past what they asked for if that can be helped. */
export function layOut(ms: Milestone[], days: Weekday[], start: string, by: string): Fit {
  const needed = ms.reduce((s, m) => s + sessionsOf(m), 0);
  const available = goalDays(days, start, by);
  const fits = needed <= available;
  const stretch = needed ? Math.max(1, Math.min(MAX_SLACK, available / needed)) : 1;
  let sum = 0;
  // One that runs alongside is due with the next one after it.
  const out = ms.map((m, i) => { sum += sessionsOf(m); return { ...m, due: nthGoalDay(days, start, Math.max(1, Math.floor((sum + (m.side ? sessionsOf(ms.slice(i).find((x) => !x.side) ?? m) : 0)) * stretch))) }; });
  const weeks = Math.max(1, (daysBetween(start, by) + 1) / 7);
  const need = Math.ceil(needed / weeks);
  return { milestones: out, lands: out[out.length - 1]?.due ?? start, fits, available, needed, needDays: fits ? null : need <= 7 && need > days.length ? need : null };
}

/** Move the current milestone's date, and every later one by as much. */
export function pushFrom(ms: Milestone[], due: string): Milestone[] {
  const cur = currentMilestone(ms);
  if (!cur) return ms;
  const by = Math.max(0, daysBetween(cur.due, due));
  return ms.map((m) => (m.reached_on ? m : { ...m, due: addDays(m.due, by) }));
}

/** The day the current milestone lands on with a little slack, from here. */
export const roomyDue = (left: number, days: Weekday[], from: string) => nthGoalDay(days, from, Math.max(1, Math.ceil(left * SLACK)));

/** The goal day that's gone worst, for dropping when there are too many. Null when nothing stands out. */
export function hardestDay(days: Weekday[], log: Tick[], lockedOn: string, today: string, off: Set<string>): Weekday | null {
  const did = new Set(log.map((l) => l.day));
  const miss = new Map<Weekday, number>();
  const from = addDays(today, -28) > lockedOn ? addDays(today, -28) : addDays(lockedOn, 1);
  for (let d = from; d < today; d = addDays(d, 1)) {
    const w = weekdayOf(d);
    if (days.includes(w) && !off.has(d) && !did.has(d)) miss.set(w, (miss.get(w) ?? 0) + 1);
  }
  const ranked = cleanDays(days).map((d) => ({ d, n: miss.get(d) ?? 0 })).sort((a, b) => b.n - a.n);
  return ranked[0]?.n ? ranked[0].d : null;
}

export type StripDay = "step" | "small" | "missed" | "off" | "ahead";
/** The last two weeks, oldest first, today last. */
export function strip(days: Weekday[], log: Tick[], lockedOn: string, today: string, off: Set<string>, length = 14): StripDay[] {
  return Array.from({ length }, (_, i) => {
    const d = addDays(today, i - length + 1);
    const mine = log.filter((l) => l.day === d);
    if (mine.length) return mine.some((l) => l.kind === "step") ? "step" : "small";
    if (d <= lockedOn || off.has(d) || !days.includes(weekdayOf(d))) return "off";
    return d === today ? "ahead" : "missed";
  });
}

// ---------------------------------------------------------------- numbers

/** Where a track stands. Null: nothing to go on yet. `counted` is how many finished items are on its list. */
export function valueOf(t: Track, logs: Amount[], counted = 0): number | null {
  if (t.kind === "count") return (t.from ?? 0) + counted;
  const mine = logs.filter((l) => l.track_id === t.id && l.amount != null).map((l) => l.amount!);
  if (!mine.length) return t.from;
  if (t.kind === "total") return tidy(mine.reduce((a, b) => a + b, t.from ?? 0));
  if (t.kind === "best") return Math.max(...mine, t.from ?? -Infinity);
  return mine[mine.length - 1]!;
}
const tidy = (n: number) => Math.round(n * 100) / 100;

/** A number that goes down (weight) is one that starts above where it's going. */
export const goesDown = (t: Track, logs: Amount[], at: number) => {
  if (t.kind !== "latest") return false;
  const start = t.from ?? logs.find((l) => l.track_id === t.id && l.amount != null)?.amount ?? null;
  return start != null && at < start;
};

/** Whether the number got there. One that moves both ways counts once it has been there, so a heavier morning takes nothing back. */
export function isMet(m: Pick<Milestone, "measure">, tracks: Track[], logs: Amount[], counts: Record<string, number>): boolean {
  const t = m.measure && tracks.find((x) => x.id === m.measure!.track);
  if (!t) return false;
  const at = m.measure!.at;
  if (t.kind !== "latest") return (valueOf(t, logs, counts[t.id] ?? 0) ?? -Infinity) >= at;
  const down = goesDown(t, logs, at);
  return logs.some((l) => l.track_id === t.id && l.amount != null && (down ? l.amount <= at : l.amount >= at));
}

/** Steps run out before the number is there: the step they repeat simply goes on. Null: nothing to repeat, so ask. */
export function goOn(m: Milestone, log: Tick[], by = 5): Milestone | null {
  if (!m.measure || !m.steps.length || currentStep(m, log)) return null;
  const again = [...m.steps].reverse().find((s) => s.times > 1);
  return again ? { ...m, steps: m.steps.map((s) => (s.id === again.id ? { ...s, times: Math.max(s.times, doneOf(s.id, log)) + by } : s)) } : null;
}

/** The next stretch of the same practice: the step they were repeating carries on, so nothing needs planning. */
export function carryOn(from: Milestone, to: Milestone, id: string): Step[] {
  const again = [...from.steps].reverse().find((s) => s.times > 1);
  return again && to.measure && !to.steps.length ? [{ ...again, id, times: Math.max(2, to.sessions) }] : [];
}

/** Every measure points at a track that exists, and the last milestone is the goal itself, never one alongside. */
export function sound(ms: Milestone[], tracks: Track[]): Milestone[] {
  return ms.map((m, i) => ({
    ...m, measure: m.measure && tracks.some((t) => t.id === m.measure!.track) && Number.isFinite(m.measure.at) ? m.measure : null,
    side: !!m.side && i < ms.length - 1,
  }));
}
