/**
 * A day on the clock, as the app draws it. The server lays it out and says whether it fits
 * (server/src/domain/dayPlan.ts). No app imports, so this tests in plain Node.
 */
import { span, toMin, toTime, type Level, type RPillar } from "./rhythm.ts";

export interface PlanRow {
  key: string | null; kind: "item" | "routine" | "event" | "work" | "meal"; id: string | null; itemId: string | null;
  title: string; from: string; to: string; minutes: number; guessed: boolean; pillar: RPillar | null; place: string | null;
  fixed: boolean; pinned: boolean; clash: boolean;
}
export interface PlanOut { key: string; itemId: string | null; title: string; minutes: number; guessed: boolean; pillar: RPillar | null }
export interface PlanCut { key: string; title: string; minutes: number; to: string | null; toLabel: string }
export interface DayPlan {
  day: string; label: string; isToday: boolean; locked: boolean; touched: boolean;
  level: Level; left: number; headline: string; line: string | null; wake: string; end: string;
  rows: PlanRow[]; out: PlanOut[]; cuts: PlanCut[]; why: string[]; better: string | null;
  late: { headline: string; line: string } | null;
  count: { total: number; done: number; timed: number };
}
export type PlanChange =
  | { op: "move"; key: string; at: string } | { op: "length"; key: string; minutes: number }
  | { op: "day"; key: string; to: string | null } | { op: "new"; title: string; at?: string | null; minutes?: number | null }
  | { op: "reorder" } | { op: "fit" } | { op: "lock" };
/** What puts a change back. Kept as the server gave it. */
export type PlanUndo = Record<string, unknown>;
export interface PlanChanged { view: DayPlan; undo: PlanUndo | null; did: string | null; note?: string | null }

export const LENGTHS = [10, 15, 30, 45, 60, 90, 120];
const GAP = 10;
const up5 = (m: number) => Math.ceil(m / 5) * 5;

/** "Monday", or "Monday 18 January" when it's over a week away. */
export function dayTitle(day: string, today: string): string {
  const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const far = (at(day) - at(today)) / 86_400_000 > 6;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", ...(far ? { day: "numeric", month: "long" } : {}) }).format(new Date(at(day)));
}

/**
 * The start time a thing gets when it's dropped between two others: `rows` without the dragged one, `i` the
 * place it lands in. Right after what comes before it, or just before the first thing of the day.
 */
export function dropTime(rows: Pick<PlanRow, "kind" | "from" | "to">[], i: number, minutes: number, floor: string): string {
  const low = toMin(floor);
  const next = rows[i];
  const before = rows.slice(0, i);
  if (!before.length) return toTime(Math.max(low, next ? Math.floor((toMin(next.from) - GAP - minutes) / 5) * 5 : low));
  // Dropped among the short things inside work hours: after the one above, not after work.
  const open = before.filter((r) => !(r.kind === "work" && next && toMin(next.from) < toMin(r.to)));
  const inside = before.find((r) => r.kind === "work" && !open.includes(r));
  const last = open.length ? open.reduce((a, b) => (toMin(b.to) >= toMin(a.to) ? b : a)) : null;
  const after = last ? toMin(last.to) + (last.kind === "meal" ? 0 : GAP) : low;
  return toTime(Math.min(1435, Math.max(low, up5(after), inside ? toMin(inside.from) : 0)));
}

/** Where the finger is, as a place in the list: `tops` and `heights` of the rows without the dragged one. */
export function dropIndex(spots: { y: number; h: number }[], y: number): number {
  const i = spots.findIndex((s) => y < s.y + s.h / 2);
  return i < 0 ? spots.length : i;
}

/** The small line under a thing: where it is, or what's odd about its time. */
export function rowLine(rows: PlanRow[], i: number, end: string): string | null {
  const r = rows[i]!;
  const prev = rows[i - 1];
  if (r.kind === "work") return r.guessed ? "Magnus's guess. Tap to set your hours." : null;
  const same = !!r.place && !!prev && prev.place === r.place && prev.to === r.from;
  return [
    r.clash ? "Overlaps something else" : null,
    r.place ? `${r.place}${same ? ", same trip" : ""}` : null,
    r.key && toMin(r.to) > toMin(end) ? `Past your ${end} stop` : null,
  ].filter(Boolean).join(" · ") || null;
}
export const lengthText = (r: { minutes: number; guessed: boolean }) => `${r.guessed ? "~" : ""}${span(r.minutes)}`;

/** The unplanned day, as an invitation: "8 things, 1 has a time". */
export function invite(p: DayPlan): { title: string; line: string } {
  const open = p.count.total - p.count.done;
  const title = `${open} thing${open === 1 ? "" : "s"}, ${p.count.timed ? `${p.count.timed} ${p.count.timed === 1 ? "has" : "have"} a time` : "none with a time"}`;
  const line = p.level === "over" ? `Magnus has a draft ready. ${p.headline}${p.cuts.length ? ", and there's a way to make it fit" : ""}.` : `Magnus has a draft ready. ${p.headline}.`;
  return { title, line };
}
/** Worth asking about: not locked in, more than a thing or two, and the day isn't over. */
export const wantsPlan = (p: DayPlan) => !p.locked && p.count.total - p.count.done > 1 && p.headline !== "The day is done";
