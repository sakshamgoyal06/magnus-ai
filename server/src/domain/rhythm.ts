import type { Pillar } from "./types.js";
import type { Repeat, Weekday } from "./comebacks.js";

/**
 * The shape of a normal day, worked out in plain code (no model, no database): where a routine with no
 * exact time goes, how full each weekday is, and what to change when it doesn't fit.
 *
 * All times are minutes from midnight. A day runs from wake to shutdown; a shutdown after midnight counts
 * as the end of the day (23:59), which is close enough for planning.
 */

export const WEEK: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const WORKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri"];
const WEEKEND: Weekday[] = ["sat", "sun"];
export const PARTS = ["morning", "afternoon", "evening", "night", "any"] as const;
export type Part = (typeof PARTS)[number];
export const PRIORITIES = ["must", "should", "nice"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Meals, getting ready, getting around: time every day loses before anything is planned. */
export const ESSENTIALS_MIN = 150;
/** Changing over between things. */
export const GAP_MIN = 10;
/** Less than this left over and the day is full: one late meeting breaks it. */
export const ROOM_MIN = 60;
/** More non-fun routine time than this on a weekend day and it stops being a weekend. */
export const WEEKEND_MAX_MIN = 120;
/** "Must" stops meaning anything past this many. */
export const MAX_MUSTS = 3;

export interface DayTimes { wake: string; shutdown: string; workStart: string; workEnd: string }
export const DEFAULT_DAY: DayTimes = { wake: "06:30", shutdown: "21:30", workStart: "10:00", workEnd: "19:00" };

export interface PlanRoutine {
  id: string; title: string; kind: "routine" | "block"; pillar: Pillar | null; part: Part;
  at: string | null; time: string; days: Weekday[]; minutes: number; priority: Priority;
  /** Planned and done days in the last two weeks, once there's enough to go on. */
  planned?: number; done?: number;
}

export const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
export const toTime = (m: number) => {
  const x = Math.max(0, Math.min(1439, Math.round(m)));
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};
/** "2h", "45 min", "1h 30m". */
export const span = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);

export function bounds(day: DayTimes): { start: number; end: number } {
  const start = toMin(day.wake);
  const end = toMin(day.shutdown);
  return { start, end: end > start ? end : 1439 };
}

export const cleanDays = (days: readonly string[]): Weekday[] => WEEK.filter((d) => days.includes(d));

/** The weekdays a repeat falls on; null for a monthly one, which isn't part of a normal day. */
export function daysOf(r: Pick<Repeat, "every" | "on">): Weekday[] | null {
  switch (r.every) {
    case "day": return [...WEEK];
    case "weekday": return [...WORKDAYS];
    case "weekend": return [...WEEKEND];
    case "week": return cleanDays(r.on ?? []);
    case "month": return null;
  }
}

export function repeatFor(days: Weekday[], time: string): Repeat {
  const d = cleanDays(days);
  if (d.length === 7) return { every: "day", time };
  if (d.join() === WORKDAYS.join()) return { every: "weekday", time };
  if (d.join() === WEEKEND.join()) return { every: "weekend", time };
  return { every: "week", on: d, time };
}

export function describeDays(days: Weekday[]): string {
  const d = cleanDays(days);
  if (d.length === 7) return "Every day";
  if (d.join() === WORKDAYS.join()) return "Weekdays";
  if (d.join() === WEEKEND.join()) return "Weekends";
  return d.map((x) => x[0]!.toUpperCase() + x.slice(1)).join(", ");
}

// ---------------------------------------------------------------- guesses

const has = (t: string, re: RegExp) => re.test(t);
/** Where most people put a thing like this, when they didn't say. Shown as a guess, one tap to change. */
export function guessPart(title: string): Part {
  const t = title.toLowerCase();
  if (has(t, /\b(journal|diary|read|reading|padhna|book|stretch|family|dinner|unwind|reflect)/)) return "evening";
  if (has(t, /\b(gym|workout|exercise|run|running|walk|yoga|swim|meditat|pranayam|surya|deep work|creative|write|writing|study|learn|practi[cs]e|plan (my|the) day|move for)/)) return "morning";
  if (has(t, /\b(call|email|invoice|errand|admin)/)) return "afternoon";
  return "any";
}

export function guessMinutes(title: string): number {
  const t = title.toLowerCase();
  const said = t.match(/(\d+)\s*(min|mins|minutes|m\b|hours?|hrs?|h\b)/);
  if (said) return Math.max(1, Math.min(720, Number(said[1]) * (said[2]!.startsWith("h") ? 60 : 1)));
  if (has(t, /\b(gym|workout|swim|class|badminton|tennis|football|cricket)/)) return 60;
  if (has(t, /\b(creative|deep work|study|write|writing)/)) return 60;
  if (has(t, /\b(journal|diary|meditat|stretch|vitamin|medicine|skincare|water|plants?)/)) return 10;
  return 30;
}

/** Which part of the day a time falls in. */
export function partOf(time: string): Exclude<Part, "any"> {
  const m = toMin(time);
  return m < 720 ? "morning" : m < 1020 ? "afternoon" : m < 1260 ? "evening" : "night";
}

// ---------------------------------------------------------------- finding a time

interface Interval { from: number; to: number }
const overlaps = (a: Interval, b: Interval) => a.from < b.to && b.from < a.to;
const spanOf = (r: Pick<PlanRoutine, "time" | "minutes">): Interval => ({ from: toMin(r.time), to: toMin(r.time) + r.minutes });

function windowsFor(part: Part, day: DayTimes): Interval[] {
  const { start, end } = bounds(day);
  const w: Record<Exclude<Part, "any">, Interval> = {
    // Half an hour to get up first.
    morning: { from: start + 30, to: Math.min(720, end) },
    afternoon: { from: Math.max(720, start + 30), to: Math.min(1020, end) },
    evening: { from: Math.max(1020, start + 30), to: end },
    night: { from: Math.max(1200, start + 30, end - 120), to: end },
  };
  return part === "any" ? [w.evening, w.morning, w.afternoon] : [w[part]];
}

/**
 * The first time in the part of the day that's free on every one of its days, on a 5-minute grid with a
 * changeover either side. Null when that part of the day has no such gap.
 */
export function findTime(r: Pick<PlanRoutine, "id" | "days" | "minutes" | "part">, others: PlanRoutine[], day: DayTimes): string | null {
  const busy = others.filter((o) => o.id !== r.id && o.days.some((d) => r.days.includes(d))).map(spanOf);
  for (const w of windowsFor(r.part, day)) {
    for (let from = Math.ceil(w.from / 5) * 5; from + r.minutes <= w.to; from += 5) {
      const mine = { from: from - GAP_MIN, to: from + r.minutes + GAP_MIN };
      if (!busy.some((b) => overlaps(mine, b))) return toTime(from);
    }
  }
  return null;
}

/** A time for a routine whatever happens: a free one if there is one, else the start of its part of the day. */
export function placeTime(r: Pick<PlanRoutine, "id" | "days" | "minutes" | "part" | "at">, others: PlanRoutine[], day: DayTimes): string {
  if (r.at) return r.at;
  return findTime(r, others, day) ?? toTime(windowsFor(r.part, day)[0]!.from);
}

/** The best `n` of the days on offer: the emptiest ones, not back to back when that can be helped. */
export function pickDays(n: number, from: Weekday[], load: (d: Weekday) => number): Weekday[] {
  const pool = cleanDays(from);
  if (n >= pool.length) return pool;
  let best: { days: Weekday[]; score: number } | null = null;
  const walk = (i: number, chosen: Weekday[]) => {
    if (chosen.length === n) {
      const idx = chosen.map((d) => WEEK.indexOf(d));
      const touching = idx.filter((x) => idx.includes((x + 1) % 7)).length;
      const score = chosen.reduce((s, d) => s + Math.max(0, load(d)), 0) + touching * 45;
      if (!best || score < best.score) best = { days: chosen, score };
      return;
    }
    for (let j = i; j < pool.length; j++) walk(j + 1, [...chosen, pool[j]!]);
  };
  walk(0, []);
  return best!.days;
}

// ---------------------------------------------------------------- how full is it

export type Level = "easy" | "full" | "over";
export interface DayLoad {
  day: Weekday; level: Level;
  /** Minutes: awake, taken by blocks, by routines (changeovers included), and left after essentials (negative: too much). */
  awake: number; blocks: number; routines: number; left: number;
}

function union(spans: Interval[]): number {
  let total = 0, end = -1;
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    total += Math.max(0, s.to - Math.max(s.from, end));
    end = Math.max(end, s.to);
  }
  return total;
}

const levelOf = (left: number): Level => (left < 0 ? "over" : left < ROOM_MIN ? "full" : "easy");
const cost = (r: PlanRoutine) => r.minutes + GAP_MIN;

export function dayLoad(routines: PlanRoutine[], d: Weekday, day: DayTimes): DayLoad {
  const { start, end } = bounds(day);
  const mine = routines.filter((r) => r.days.includes(d));
  // Only the part of a block that falls in the waking day counts.
  const blocks = union(mine.filter((r) => r.kind === "block").map(spanOf).map((s) => ({ from: Math.max(start, s.from), to: Math.min(end, s.to) })).filter((s) => s.to > s.from));
  const did = mine.filter((r) => r.kind === "routine").reduce((s, r) => s + cost(r), 0);
  const left = end - start - ESSENTIALS_MIN - blocks - did;
  return { day: d, level: levelOf(left), awake: end - start, blocks, routines: did, left };
}

export interface Clash { a: string; b: string; days: Weekday[] }

/** Things sitting on top of each other. A routine inside a block counts; two blocks don't. */
export function clashes(routines: PlanRoutine[]): Clash[] {
  const out: Clash[] = [];
  routines.forEach((a, i) => routines.slice(i + 1).forEach((b) => {
    if (a.kind === "block" && b.kind === "block") return;
    const days = a.days.filter((d) => b.days.includes(d));
    if (days.length && overlaps(spanOf(a), spanOf(b))) out.push({ a: a.id, b: b.id, days });
  }));
  return out;
}

// ---------------------------------------------------------------- what to change

export interface Patch { id: string; days?: Weekday[]; part?: Part; at?: string | null; minutes?: number; status?: "stopped" }
export interface Suggestion {
  /** The same words for the same change, so a second look doesn't reshuffle. */
  id: string; title: string; why: string;
  /** Empty: something only they can decide. */
  patches: Patch[];
}
export interface WeekCheck {
  days: DayLoad[]; level: Level; headline: string; line: string; suggestions: Suggestion[];
}

const names = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const LONG: Record<Weekday, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

export function describeWhichDays(ds: Weekday[]): string {
  const d = cleanDays(ds);
  if (d.length === 7) return "Every day";
  if (d.join() === WORKDAYS.join()) return "Every weekday";
  if (d.join() === WEEKEND.join()) return "The weekend";
  return names(d.map((x) => LONG[x]));
}

function apply(rs: PlanRoutine[], patches: Patch[], day: DayTimes): PlanRoutine[] {
  let out = rs;
  for (const p of patches) {
    if (p.status === "stopped") { out = out.filter((r) => r.id !== p.id); continue; }
    out = out.map((r) => (r.id === p.id ? { ...r, ...(p.days ? { days: p.days } : {}), ...(p.minutes ? { minutes: p.minutes } : {}), ...(p.part ? { part: p.part } : {}), ...(p.at !== undefined ? { at: p.at } : {}) } : r));
    if (p.part || p.at !== undefined) {
      const me = out.find((r) => r.id === p.id);
      if (me) out = out.map((r) => (r.id === me.id ? { ...me, time: placeTime(me, out, day) } : r));
    }
  }
  return out;
}

/**
 * Look at a normal week as a whole: is any day more than it can hold, is the weekend still a weekend, does
 * anything sit on top of something else, and does what they plan match what they do. Each suggestion is
 * checked against the ones before it, so taking all of them leads somewhere that fits.
 */
export function checkWeek(routines: PlanRoutine[], day: DayTimes): WeekCheck {
  const load = (rs: PlanRoutine[]) => WEEK.map((d) => dayLoad(rs, d, day));
  const now = load(routines);
  const suggestions: Suggestion[] = [];
  let sim = routines;
  const add = (s: Suggestion) => { suggestions.push(s); sim = apply(sim, s.patches, day); };
  const rank = (r: PlanRoutine) => PRIORITIES.indexOf(r.priority);
  /** Least important first, then the longest. Blocks aren't up for discussion. */
  const softest = (rs: PlanRoutine[]) => rs.filter((r) => r.kind === "routine").sort((a, b) => rank(b) - rank(a) || b.minutes - a.minutes || a.title.localeCompare(b.title));

  // 1. Two things at once: move the less important one to a free time, in its own part of the day if it has one.
  for (const c of clashes(routines)) {
    const pair = [c.a, c.b].map((id) => sim.find((r) => r.id === id)!).filter(Boolean);
    if (pair.length < 2 || !clashes(pair).length) continue;
    const mover = softest(pair)[0];
    if (!mover) continue;
    const other = pair.find((r) => r.id !== mover.id)!;
    const part = [mover.part, partOf(mover.time), "evening", "morning", "afternoon"].find((p) => findTime({ ...mover, part: p as Part }, sim, day)) as Part | undefined;
    if (!part) {
      add({ id: `clash:${mover.id}:${other.id}`, title: `${mover.title} and ${other.title} are at the same time`, why: `No other time is free for ${mover.title}. Shorten it or do it on fewer days.`, patches: [] });
      continue;
    }
    const time = findTime({ ...mover, part }, sim, day)!;
    add({ id: `clash:${mover.id}:${other.id}`, title: `Move ${mover.title} to ${time}`, why: `At ${mover.time} it runs into ${other.title}.`, patches: [{ id: mover.id, part, at: null }] });
  }

  // 2. Weekends are for fun: anything that isn't Joy or a must can stay on weekdays.
  const heavy = WEEKEND.filter((d) => {
    const l = dayLoad(sim, d, day);
    const chores = sim.filter((r) => r.kind === "routine" && r.pillar !== "joy" && r.days.includes(d)).reduce((s, r) => s + cost(r), 0);
    return chores > WEEKEND_MAX_MIN || l.level === "over";
  });
  if (heavy.length) {
    const move = sim.filter((r) => r.kind === "routine" && r.pillar !== "joy" && r.priority !== "must" && r.days.some((d) => heavy.includes(d)) && r.days.some((d) => !WEEKEND.includes(d)));
    if (move.length) {
      const each = Math.round(move.reduce((s, r) => s + cost(r) * r.days.filter((d) => WEEKEND.includes(d)).length, 0) / 2);
      add({
        id: `weekend:${move.map((r) => r.id).join(",")}`, title: "Keep the weekend for fun",
        why: `${names(move.map((r) => r.title))} on weekdays only. About ${span(each)} back on each weekend day.`,
        patches: move.map((r) => ({ id: r.id, days: r.days.filter((d) => !WEEKEND.includes(d)) })),
      });
    }
  }

  // 3. Days that hold more than they can: fewer days for the least important thing, then shorter, then parked.
  for (let i = 0; i < 6; i++) {
    const over = load(sim).filter((l) => l.level === "over").map((l) => l.day);
    if (!over.length) break;
    const used = new Set(suggestions.filter((s) => s.id.startsWith("over:")).flatMap((s) => s.patches.map((p) => p.id)));
    const on = softest(sim).filter((r) => !used.has(r.id) && r.days.some((d) => over.includes(d)));
    const why = (r: PlanRoutine) => {
      const mine = cleanDays(r.days.filter((d) => over.includes(d)));
      const which = describeWhichDays(mine);
      const plural = mine.length > 1 && !/^(Every|The)/.test(which);
      return `${which} ${plural ? "hold" : "holds"} more than fits, and ${r.title} is ${r.priority === "nice" ? "nice to have" : r.priority === "should" ? "not a must" : "a must, so keep it but shorter"}.`;
    };
    const often = on.find((r) => r.priority !== "must" && r.days.length > 3);
    const long = on.find((r) => r.minutes >= 40);
    const park = on.find((r) => r.priority === "nice");
    if (often) {
      const without = sim.filter((r) => r.id !== often.id);
      const days = pickDays(3, often.days, (d) => 1000 - dayLoad(without, d, day).left);
      add({ id: `over:days:${often.id}:${days.join("")}`, title: `${often.title} 3 times a week`, why: `${why(often)} ${describeDays(days)} have the most room.`, patches: [{ id: often.id, days }] });
    } else if (long) {
      const minutes = Math.max(20, Math.round(long.minutes / 2 / 5) * 5);
      add({ id: `over:short:${long.id}`, title: `${long.title} in ${span(minutes)}`, why: why(long), patches: [{ id: long.id, minutes }] });
    } else if (park) {
      add({ id: `over:park:${park.id}`, title: `Park ${park.title} for now`, why: why(park), patches: [{ id: park.id, status: "stopped" }] });
    } else {
      add({ id: "over:left", title: "Something has to give", why: `${describeWhichDays(over)} still won't fit. Pick one to drop, or move your wake or shutdown time.`, patches: [] });
      break;
    }
  }

  // 4. What they plan against what they do: fewer days they keep beats more they miss.
  for (const r of sim) {
    if (r.kind !== "routine" || !r.planned || r.planned < 6 || r.days.length < 3) continue;
    const rate = (r.done ?? 0) / r.planned;
    if (rate >= 0.5 || suggestions.some((s) => s.patches.some((p) => p.id === r.id))) continue;
    const n = Math.max(1, Math.min(r.days.length - 1, Math.round(r.days.length * rate) + 1));
    const days = pickDays(n, r.days, (d) => 1000 - dayLoad(sim, d, day).left);
    add({ id: `real:${r.id}:${days.join("")}`, title: `${r.title} on ${describeDays(days)}`, why: `Done ${r.done ?? 0} of the last ${r.planned} times. ${n === 1 ? "One day" : `${n} days`} you keep beats ${r.days.length} you miss.`, patches: [{ id: r.id, days }] });
  }

  // 5. Everything can't be a must.
  const musts = routines.filter((r) => r.kind === "routine" && r.priority === "must");
  if (musts.length > MAX_MUSTS) suggestions.push({ id: "musts", title: `${musts.length} musts is too many`, why: `Pick ${MAX_MUSTS}. On a bad day only the musts count.`, patches: [] });

  const level: Level = now.some((l) => l.level === "over") ? "over" : now.some((l) => l.level === "full") ? "full" : "easy";
  const over = now.filter((l) => l.level === "over");
  const full = now.filter((l) => l.level === "full");
  const worst = Math.max(0, ...over.map((l) => -l.left));
  const roomiest = Math.min(...now.map((l) => l.left));
  const headline = level === "over" ? "Too much for the hours you have" : clashes(routines).length ? "It fits, but some of it overlaps" : level === "full" ? "Tight, but doable" : "This looks doable";
  const line = level === "over"
    ? `${describeWhichDays(over.map((l) => l.day))}: up to ${span(worst)} more than fits, after ${span(ESSENTIALS_MIN)} for meals and getting around.`
    : level === "full"
      ? `${describeWhichDays(full.map((l) => l.day))}: under an hour to spare. One long call and something slips.`
      : `At least ${span(Math.max(0, roomiest))} free every day, after ${span(ESSENTIALS_MIN)} for meals and getting around.`;
  return { days: now, level, headline, line, suggestions };
}

// ---------------------------------------------------------------- one real day

export interface DayEvent { title: string; from: number; to: number }
export interface DayTask { id: string; title: string; minutes: number; hasDeadline: boolean }
export interface TodayCheck {
  level: Level; left: number; line: string;
  /** What could go: routines to let slip today (never a must), then to-dos that can wait. */
  slip: { kind: "routine" | "item"; id: string; title: string; minutes: number }[];
}

/**
 * Today as it really is: the normal day plus today's events and to-dos, counted from now on. The things
 * to let go of are the fewest, softest ones that make the rest fit.
 */
export function checkToday(a: { routines: PlanRoutine[]; events: DayEvent[]; tasks: DayTask[]; day: DayTimes; now: number }): TodayCheck {
  const { start, end } = bounds(a.day);
  const from = Math.max(start, Math.min(a.now, end));
  // The day is over: nothing left to plan or to feel behind on.
  if (from >= end) return { level: "easy", left: 0, line: "The day is done.", slip: [] };
  const share = (end - from) / Math.max(1, end - start);
  const ahead = (s: Interval) => ({ from: Math.max(from, s.from), to: Math.min(end, s.to) });
  const fixed = union([...a.routines.filter((r) => r.kind === "block").map(spanOf), ...a.events].map(ahead).filter((s) => s.to > s.from));
  const todo = a.routines.filter((r) => r.kind === "routine");
  let left = Math.round(end - from - fixed - ESSENTIALS_MIN * share - todo.reduce((s, r) => s + cost(r), 0) - a.tasks.reduce((s, t) => s + t.minutes + GAP_MIN, 0));
  const total = left;
  const slip: TodayCheck["slip"] = [];
  const soft = [
    ...todo.filter((r) => r.priority === "nice").map((r) => ({ kind: "routine" as const, id: r.id, title: r.title, minutes: r.minutes })),
    ...a.tasks.filter((t) => !t.hasDeadline).sort((x, y) => y.minutes - x.minutes).map((t) => ({ kind: "item" as const, id: t.id, title: t.title, minutes: t.minutes })),
    ...todo.filter((r) => r.priority === "should").map((r) => ({ kind: "routine" as const, id: r.id, title: r.title, minutes: r.minutes })),
  ];
  for (const s of soft) {
    if (left >= 0) break;
    slip.push(s);
    left += s.minutes + GAP_MIN;
  }
  const level = levelOf(total);
  const line = level === "over" ? `About ${span(Math.max(5, Math.round(-total / 5) * 5))} more than fits in what's left of today.`
    : level === "full" ? "It fits, with little to spare." : `About ${span(Math.round(total / 5) * 5)} to spare.`;
  return { level, left: total, line, slip };
}
