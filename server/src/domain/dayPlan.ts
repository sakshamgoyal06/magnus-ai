import { guessPart, span, toTime, type Level, type Part } from "./rhythm.js";
import type { Pillar } from "./types.js";

/**
 * One real day, laid out on the clock in plain code (no model, no database): where each thing goes, whether
 * it all fits, why it's in this order and what to move when it doesn't. The same day always gives the same
 * answer. Times are minutes from midnight on the person's own clock.
 *
 * Who wins a spot, in order: calendar events and things with their own reminder, then what the person placed
 * by hand, then meals, then a plan already locked in, then everything else by how much it matters.
 */

export interface PlanThing {
  /** "item:<id>" or "routine:<id>". */
  key: string;
  kind: "item" | "routine"; id: string; itemId: string | null; title: string;
  minutes: number;
  /** Nobody said how long it takes. */
  guessed: boolean;
  pillar: Pillar | null; energy: "low" | "medium" | "high" | null;
  part: Part;
  /** The time it usually happens: kept when it's free. */
  prefer: number | null;
  /** Its own reminder time. */
  fixedAt: number | null;
  /** 0 never goes, then 1 (only if it has to) to 3 (first to go). */
  soft: 0 | 1 | 2 | 3;
  /** The focus goal it moves. */
  goal: string | null;
  out: boolean;
  /** Needs somewhere to be open: never before or after hours. */
  shop: boolean;
  /** Things in the same spot are one trip. */
  spot: string | null; place: string | null;
  /** Belongs in working hours. */
  work: boolean;
  /** The last thing of the day: journaling. */
  last: boolean;
}
export interface PlanBlock { id: string; kind: "work" | "event"; title: string; from: number; to: number; place?: string | null; itemId?: string | null }
export interface SavedSlot { key: string; /** Below 0: only its length is kept, it has no spot. */ from: number; minutes: number; /** Put there by the person. */ pinned: boolean }

export interface DayInput {
  things: PlanThing[]; blocks: PlanBlock[]; saved: SavedSlot[];
  wake: number; end: number;
  /** Minutes now, when the day is today. */
  now: number | null;
}

export interface Placed { thing: PlanThing; from: number; to: number; pinned: boolean; clash: boolean; inWork: boolean }
export interface Meal { title: string; from: number; to: number }
export interface Layout { placed: Placed[]; unplaced: PlanThing[]; meals: Meal[]; left: number; trips: number; start: number }

export const CHANGE_MIN = 10;
/** Getting there, and getting back. */
export const TRAVEL_MIN = 20;
/** Short enough to do in a break at work. */
export const BREAK_MIN = 15;
const DINNERS = [1200, 1230, 1260];
const TIGHT_MIN = 60;
const STEP = 5;
/** When shops, banks and repair places can be counted on. */
const SHOPS = { from: 600, to: 1230 };

interface Busy { from: number; to: number; kind: "thing" | "event" | "work" | "meal"; out: boolean; spot: string | null; short: boolean }
const up = (m: number) => Math.ceil(m / STEP) * STEP;
const hits = (a: { from: number; to: number }, b: { from: number; to: number }) => a.from < b.to && b.from < a.to;

/** Room needed between a thing and its neighbour. */
function between(t: Pick<PlanThing, "out" | "spot">, b: Busy): number {
  if (b.kind === "meal") return t.out ? CHANGE_MIN : 0;
  if (b.kind === "thing" && t.spot && t.spot === b.spot) return 0;
  return t.out || b.out ? TRAVEL_MIN : CHANGE_MIN;
}

const inWorkOk = (t: PlanThing) => !t.out && (t.work || t.minutes <= BREAK_MIN);

function window(t: PlanThing, wake: number, end: number): { from: number; to: number } {
  if (t.shop) return { from: Math.max(SHOPS.from, wake), to: Math.min(SHOPS.to, end) };
  const part = t.part === "any" ? (t.energy === "high" ? "morning" : t.energy === "low" ? "evening" : "any") : t.part;
  switch (part) {
    case "morning": return { from: wake, to: Math.min(720, end) };
    case "afternoon": return { from: 720, to: Math.min(1020, end) };
    case "evening": return { from: 1020, to: end };
    case "night": return { from: Math.max(1020, end - 120), to: end };
    default: return { from: wake, to: end };
  }
}
const wantsLate = (t: PlanThing) => !t.out && t.energy !== "high" && (t.part === "evening" || t.part === "night" || (t.part === "any" && t.energy === "low"));

const rank = (t: PlanThing) => (t.last ? 0 : t.goal ? 1 : t.soft === 0 ? 2 : t.soft === 1 ? 3 : t.soft === 2 ? 4 : 5) + (t.minutes <= BREAK_MIN && !t.last ? 0.5 : 0);

/** The day on the clock. Dinner is at eight, unless a later one makes room for something that wouldn't fit. */
export function layOut(a: DayInput): Layout {
  let best = layOutWith(a, DINNERS[0]!);
  for (const at of DINNERS.slice(1)) {
    if (!best.unplaced.length) break;
    const other = layOutWith(a, at);
    if (other.unplaced.length < best.unplaced.length) best = other;
  }
  return best;
}

function layOutWith(a: DayInput, dinner: number): Layout {
  const start = a.now == null ? a.wake : Math.max(a.wake, up(a.now));
  const end = a.end;
  const work = a.blocks.filter((b) => b.kind === "work");
  const busy: Busy[] = a.blocks.filter((b) => b.kind === "event").map((b) => ({ from: b.from, to: b.to, kind: "event", out: !!b.place, spot: null, short: false }));
  const placed: Placed[] = [];
  const unplaced: PlanThing[] = [];
  const within = (s: { from: number; to: number }) => work.some((w) => s.from >= w.from && s.to <= w.to);
  const put = (thing: PlanThing, from: number, pinned: boolean) => {
    const slot = { from, to: from + thing.minutes };
    // Put by hand into work hours, it's shown as an overlap too, unless it's short or is work.
    const clash = busy.some((b) => b.kind !== "meal" && hits(slot, b)) || (pinned && !inWorkOk(thing) && work.some((w) => hits(slot, w)));
    placed.push({ thing, ...slot, pinned, clash, inWork: within(slot) });
    busy.push({ ...slot, kind: "thing", out: thing.out, spot: thing.spot, short: thing.minutes <= BREAK_MIN });
  };
  const waiting = new Map(a.things.map((t) => [t.key, t]));
  const take = (t: PlanThing, from: number, pinned: boolean) => { put(t, from, pinned); waiting.delete(t.key); };

  // 1. What has a time of its own. One whose time went by today is looked for a new one.
  for (const t of a.things) if (t.fixedAt != null && (a.now == null || t.fixedAt + t.minutes > a.now)) take(t, t.fixedAt, false);
  // 2. What they placed by hand stays, even on top of something: that's shown, not undone.
  for (const s of a.saved) { const t = waiting.get(s.key); if (t && s.pinned && (a.now == null || s.from + t.minutes > a.now)) take(t, s.from, true); }
  const clear = (t: PlanThing, from: number, to: number) => busy.every((b) => { const g = between(t, b); return from >= b.to + g || to + g <= b.from; })
    && work.every((w) => from >= w.to + (t.out ? TRAVEL_MIN : CHANGE_MIN) || to + (t.out ? TRAVEL_MIN : CHANGE_MIN) <= w.from || (inWorkOk(t) && from >= w.from && to <= w.to));
  const free = (t: PlanThing, from: number, to: number) => busy.every((b) => !hits({ from, to }, b))
    && work.every((w) => !hits({ from, to }, w) || (inWorkOk(t) && from >= w.from && to <= w.to));

  // 3. Getting ready and eating. Worked out the same all day long, so lunch doesn't creep as the clock moves.
  const meals: Meal[] = [];
  const kept = a.saved.filter((s) => !s.pinned && s.from >= 0 && waiting.has(s.key)).map((s) => ({ from: s.from - CHANGE_MIN, to: s.from + s.minutes + CHANGE_MIN }));
  const meal = (title: string, ideal: number, lo: number, hi: number, skip: RegExp | null) => {
    if (hi <= start || (skip && a.blocks.some((b) => b.kind === "event" && skip.test(b.title) && hits(b, { from: lo, to: hi })))) return;
    if (work.some((w) => w.from <= ideal && w.to >= ideal + 45)) return;
    for (const minutes of [45, 30, 20]) {
      let best: number | null = null, least = Infinity;
      for (let from = up(lo); from + minutes <= Math.min(hi, end); from += STEP) {
        const s = { from, to: from + minutes };
        if (busy.some((b) => hits(s, b)) || work.some((w) => hits(s, w))) continue;
        // A plan already made was made around its meals: they stay out of its way.
        const cost = Math.abs(from - ideal) + (kept.some((b) => hits(s, b)) ? 300 : 0);
        if (cost < least) { best = from; least = cost; }
      }
      if (best != null) {
        if (best + minutes <= start) return;
        meals.push({ title, from: best, to: best + minutes });
        busy.push({ from: best, to: best + minutes, kind: "meal", out: false, spot: null, short: false });
        return;
      }
    }
  };
  meal("Breakfast and getting ready", a.wake, a.wake, a.wake + 210, null);
  meal("Lunch", 780, 720, 930, /lunch|brunch/i);
  meal("Dinner", dinner, 1110, 1320, /dinner/i);

  // 4. The plan as it was, where nothing has come in the way.
  for (const s of a.saved) { const t = waiting.get(s.key); if (t && !s.pinned && s.from >= 0 && s.from + t.minutes > (a.now ?? -1) && free(t, s.from, s.from + t.minutes)) take(t, s.from, false); }

  // 5. Everything else, what matters most first. Things in one spot go as one trip.
  const spotFor = (group: PlanThing[]): number | null => {
    const first = group[0]!;
    const minutes = group.reduce((s, t) => s + t.minutes, 0);
    const shape: PlanThing = { ...first, minutes, out: group.some((t) => t.out), shop: group.some((t) => t.shop) };
    const w = window(shape, a.wake, end);
    const late = wantsLate(shape);
    let best: { from: number; cost: number } | null = null;
    for (let from = start; from + minutes <= end; from += STEP) {
      const to = from + minutes;
      if (shape.shop && (from < SHOPS.from || to > SHOPS.to)) continue;
      if (!clear(shape, from, to)) continue;
      const inside = within({ from, to });
      let cost = Math.max(0, w.from - from, to - w.to) * 2;
      if (first.last) cost = end - to;
      else if (first.prefer != null && first.prefer >= start) cost = Math.abs(from - first.prefer);
      else if (shape.work && work.length) cost = inside ? (from - work[0]!.from) * 0.1 : 120;
      else cost += (late ? end - to : from - Math.min(from, Math.max(w.from, start))) * 0.1 + (inside ? 90 : 0);
      // Another stop in the same place, or another short thing, right next to it.
      if (busy.some((b) => b.kind === "thing" && ((shape.spot && b.spot === shape.spot && (b.to === from || b.from === to)) || (b.short && minutes <= BREAK_MIN && (from - b.to === CHANGE_MIN || b.from - to === CHANGE_MIN))))) cost -= shape.spot ? 200 : 15;
      if (!best || cost < best.cost) best = { from, cost };
    }
    return best?.from ?? null;
  };
  const queue = [...waiting.values()].sort((x, y) => rank(x) - rank(y) || y.minutes - x.minutes || x.title.localeCompare(y.title) || x.key.localeCompare(y.key));
  const gone = new Set<string>();
  for (const t of queue) {
    if (gone.has(t.key)) continue;
    const group = t.spot ? queue.filter((x) => !gone.has(x.key) && x.spot === t.spot) : [t];
    let from = group.length > 1 ? spotFor(group) : null;
    if (from != null) {
      for (const g of group) { put(g, from, false); gone.add(g.key); from += g.minutes; }
      continue;
    }
    gone.add(t.key);
    from = spotFor([t]);
    if (from == null) unplaced.push(t); else put(t, from, false);
  }

  placed.sort((x, y) => x.from - y.from || x.to - y.to);
  const trips = countTrips(placed);
  let covered = 0, at = start;
  for (const s of [...a.blocks, ...placed, ...meals].sort((x, y) => x.from - y.from)) { const from = Math.max(at, s.from), to = Math.min(end, s.to); if (to > from) { covered += to - from; at = to; } }
  const changes = placed.filter((p) => !p.inWork && p.from >= start).length * CHANGE_MIN + trips * TRAVEL_MIN;
  return { placed, unplaced, meals: meals.sort((x, y) => x.from - y.from), left: Math.max(0, end - start - covered - changes), trips, start };
}

/** How many times they leave the house: stops in one spot, one after the other, are one. */
function countTrips(placed: Placed[]): number {
  let n = 0;
  let prev: Placed | null = null;
  for (const p of placed) {
    if (p.thing.out && !(prev?.thing.spot && prev.thing.spot === p.thing.spot && p.from - prev.to <= CHANGE_MIN)) n++;
    prev = p;
  }
  return n;
}

// ---------------------------------------------------------------- what it means

/** The fewest, softest things to move so the rest fits. Empty when that isn't enough. */
export function findCuts(a: DayInput, now: Layout = layOut(a)): PlanThing[] {
  if (!now.unplaced.length) return [];
  const pinned = new Set(a.saved.filter((s) => s.pinned).map((s) => s.key));
  const open = new Set(now.unplaced.map((t) => t.key));
  const soft = a.things.filter((t) => t.soft > 0 && t.fixedAt == null && !pinned.has(t.key))
    .sort((x, y) => y.soft - x.soft || Number(open.has(y.key)) - Number(open.has(x.key)) || y.minutes - x.minutes || x.key.localeCompare(y.key));
  const fits = (drop: PlanThing[]) => { const d = new Set(drop.map((t) => t.key)); return !layOut({ ...a, things: a.things.filter((t) => !d.has(t.key)), saved: a.saved.filter((s) => s.pinned) }).unplaced.length; };
  for (const t of soft) if (fits([t])) return [t];
  if (soft.length <= 14) for (let i = 0; i < soft.length; i++) for (let j = i + 1; j < soft.length; j++) if (fits([soft[i]!, soft[j]!])) return [soft[i]!, soft[j]!];
  const drop: PlanThing[] = [];
  for (const t of soft) {
    drop.push(t);
    if (!fits(drop)) continue;
    // Take back whatever turned out not to be needed, the ones that matter most first.
    for (const back of [...drop].reverse()) { const less = drop.filter((x) => x !== back); if (less.length && fits(less)) drop.splice(drop.indexOf(back), 1); }
    return drop;
  }
  return [];
}

export const round5 = (m: number) => Math.round(m / 5) * 5;
export const names = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** "Photos and Filing to Sunday, Gym to its next day". */
export const cutsText = (cuts: { title: string; to: string }[]) =>
  [...new Set(cuts.map((c) => c.to))].map((d) => `${names(cuts.filter((c) => c.to === d).map((c) => c.title))} to ${d}`).join(", ");

export interface Verdict { level: Level; headline: string; line: string | null }

/** One line: does it fit, and how much is left. `cuts` come with the day each would move to, in words. */
export function verdict(a: DayInput, l: Layout, cuts: { title: string; to: string }[]): Verdict {
  if (a.now != null && l.start >= a.end) return { level: "easy", headline: "The day is done", line: a.things.length ? "What's left can go to another day." : null };
  if (l.unplaced.length) {
    const over = round5(l.unplaced.reduce((s, t) => s + t.minutes + CHANGE_MIN, 0) - l.left);
    const n = l.unplaced.length;
    const headline = over > 0 ? `${span(over)} too much` : n === 1 ? "1 thing doesn't fit" : `${n} things don't fit`;
    if (!cuts.length) return { level: "over", headline, line: "Everything left is a must or has its own time, so you'll have to choose." };
    const one = new Set(cuts.map((c) => c.to)).size === 1;
    return { level: "over", headline, line: one ? `Move ${names(cuts.map((c) => c.title))} to ${cuts[0]!.to} and the rest fits.` : `The rest fits if these move: ${cutsText(cuts)}.` };
  }
  if (!l.placed.length) return { level: "easy", headline: "Nothing to fit in", line: null };
  const clash = l.placed.find((p) => p.clash);
  if (clash) return { level: "full", headline: "It fits, but two things overlap", line: `${clash.thing.title} at ${toTime(clash.from)} runs into ${a.blocks.find((b) => hits(clash, b))?.title ?? l.placed.find((p) => p !== clash && hits(clash, p))?.thing.title ?? "something else"}.` };
  const past = l.placed.reduce((x, p) => (p.to > x.to ? p : x), l.placed[0]!);
  if (past.to > a.end && past.thing.fixedAt == null) return { level: "full", headline: `It fits, but runs past ${toTime(a.end)}`, line: `${past.thing.title} ends at ${toTime(past.to)}.` };
  const left = round5(l.left);
  if (left < TIGHT_MIN) {
    const first = [...l.placed].filter((p) => p.thing.soft > 0 && p.thing.fixedAt == null && !p.inWork).sort((x, y) => y.thing.soft - x.thing.soft || y.from - x.from)[0];
    return { level: "full", headline: left ? `Doable, ${span(left)} to spare` : "Doable, nothing to spare", line: first ? `Tight, though. If something runs long, ${first.thing.title} is what slips.` : "Tight, though. One long call and something slips." };
  }
  return { level: "easy", headline: `Doable, ${span(left)} to spare`, line: null };
}

/** Up to three true reasons for the order, the most useful first. */
export function reasons(l: Layout): string[] {
  const out: string[] = [];
  const flexible = l.placed.filter((p) => p.thing.fixedAt == null && !p.pinned);
  const runs = new Map<string, Placed[]>();
  for (const p of l.placed) if (p.thing.out && p.thing.spot) runs.set(p.thing.spot, [...(runs.get(p.thing.spot) ?? []), p]);
  for (const r of runs.values()) {
    if (r.length < 2 || !r.every((p, i) => !i || p.from === r[i - 1]!.to)) continue;
    out.push(`${r.length} stops${r[0]!.thing.place ? ` near ${r[0]!.thing.place}` : ""} in one trip. Saves about ${span((r.length - 1) * TRAVEL_MIN)}.`);
  }
  const goal = flexible.find((p) => p.thing.goal);
  if (goal) out.push(`${goal.thing.title} gets its time before the small things, because it moves ${goal.thing.goal}.`);
  const fresh = flexible.find((p) => p.thing.energy === "high" && p !== goal && p.to <= 780);
  if (fresh) out.push(`${fresh.thing.title} early, while you're fresh.`);
  const breaks = flexible.filter((p) => p.inWork && !p.thing.work);
  if (breaks.length) out.push(`${names(breaks.map((p) => p.thing.title))} in a break at work. Short enough, and it keeps your evening free.`);
  const last = flexible.filter((p) => p.thing.energy === "low" || p.thing.last).at(-1);
  if (last && last === l.placed.at(-1) && l.placed.length > 2) out.push(`${last.thing.title} last, because it needs the least from you.`);
  return out.slice(0, 3);
}

/** Their own order against Magnus's: said only when it really costs something. */
export function betterOrder(a: DayInput, l: Layout): string | null {
  if (!a.saved.some((s) => s.pinned)) return null;
  const best = layOut({ ...a, saved: [] });
  if (best.unplaced.length < l.unplaced.length) return "Another order fits everything in.";
  const cost = best.unplaced.length === l.unplaced.length ? (l.trips - best.trips) * TRAVEL_MIN : 0;
  return cost > 0 ? `This order costs about ${span(cost)} more, going out twice.` : null;
}

/** What was planned for earlier today and is still open. */
export function missed(a: DayInput): { key: string; from: number }[] {
  if (a.now == null) return [];
  const open = new Map(a.things.map((t) => [t.key, t]));
  return a.saved.filter((s) => s.from >= 0 && open.has(s.key) && s.from + s.minutes <= a.now!).map((s) => ({ key: s.key, from: s.from }));
}

const WORKY = /\b(client|deck|review|stand-?up|sprint|report|analysis|proposal|presentation|ppt|slides|okrs?|roadmap|jira|pull request|code|deploy|interview candidate|manager|team)\b/i;
export const looksLikeOffice = (title: string, pillar: Pillar | null, needs: readonly string[]) => WORKY.test(title) || (pillar === "wealth" && needs.includes("laptop"));
export const partFor = (title: string): Part => guessPart(title);
