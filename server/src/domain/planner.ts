import { createHash } from "node:crypto";
import type { Db } from "../db/db.js";
import { advanceRecurring, localTime, recurringFor, zonedInstant } from "./comebacks.js";
import {
  betterOrder, cutsText, findCuts, layOut, looksLikeOffice, missed, partFor, reasons, verdict,
  type DayInput, type Layout, type PlanBlock, type PlanThing, type SavedSlot,
} from "./dayPlan.js";
import { createItem, getItem, softDelete, updateItem } from "./items.js";
import { guessMinutes, span, toMin, toTime, type Level } from "./rhythm.js";
import { WORK_ID, dayTimes, markRoutine, planned, roomiestDay, type CalEvent, type Routine } from "./routines.js";
import { addDays, daysBetween, localDate } from "./time.js";
import type { Fit, Item, Pillar } from "./types.js";
import { estimateMinutes } from "./whatNow.js";

/**
 * Planning a day: reads what's on it, lays it out (dayPlan.ts) and keeps what the person decided.
 *
 * What's kept is small: where each thing was put, in `day_log.plan`, and `approved_at` once they lock it in.
 * Everything else is worked out again on every read, so something new, done or moved never leaves a stale plan.
 * A time given by the plan doesn't ring. A thing with a reminder of its own keeps one date: moving it in the
 * plan moves the reminder, and a repeating routine rings at its planned time for that day only.
 */

interface Ctx { tz: string; now: Date }
interface StoredPlan { v: 1; slots: SavedSlot[] }

export interface PlanRow {
  key: string | null; kind: "item" | "routine" | "event" | "work" | "meal";
  id: string | null; itemId: string | null; title: string; from: string; to: string; minutes: number;
  guessed: boolean; pillar: Pillar | null; place: string | null;
  /** Its own reminder or calendar time. */
  fixed: boolean; pinned: boolean; clash: boolean;
}
export interface PlanCut { key: string; title: string; minutes: number; /** Null: a routine, back on its next day. */ to: string | null; toLabel: string }
export interface PlanView {
  day: string; label: string; isToday: boolean;
  /** Locked in by them. */
  locked: boolean;
  /** They've put things somewhere, locked or not. */
  touched: boolean;
  level: Level; left: number; headline: string; line: string | null;
  wake: string; end: string;
  rows: PlanRow[];
  /** What has no room. */
  out: { key: string; itemId: string | null; title: string; minutes: number; guessed: boolean; pillar: Pillar | null }[];
  cuts: PlanCut[];
  why: string[];
  /** Their order costs more than Magnus's: what it costs. */
  better: string | null;
  late: { headline: string; line: string } | null;
  /** To do that day, done already, and how many came with a time of their own. */
  count: { total: number; done: number; timed: number };
}

const LATE_MIN = 30;
const LONG_AGO = 120;
/** Minutes since the first thing planned for earlier that is still open. */
const behind = (a: DayInput) => { const m = missed(a); return m.length ? a.now! - Math.min(...m.map((x) => x.from)) : 0; };

const dayName = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long" }).format(new Date(`${day}T00:00:00Z`));
/** "today", "tomorrow", "Saturday", "Saturday 16 January". */
export function dayLabel(day: string, today: string): string {
  const n = daysBetween(today, day);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n > 1 && n < 7) return dayName(day);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${day}T00:00:00Z`));
}

const OUTSIDE = /\b(pick ?up|collect|drop off|deliver|visit|bank|market|shop for|buy|dry ?clean\w*|tailor|pharmacy|chemist|haircut|salon|petrol|post office|courier|passport office|rto)\b/i;
const FROM_HERE = /^(call|phone|ring|email|mail|message|text|whatsapp|ask|tell|pay)\b|\b(online|amazon|flipkart|blinkit|zepto|swiggy)\b/i;
function goesOut(i: Item, home: boolean): boolean {
  if (home) return false;
  if (i.fit?.where === "out" || i.fit?.needs?.includes("out")) return true;
  if (FROM_HERE.test(i.title) || i.fit?.needs?.includes("phone")) return false;
  return !!i.place_id || OUTSIDE.test(i.title);
}

const SMALL: Partial<Record<Item["type"], number>> = { reminder: 5, memory: 5, question: 5, follow_up: 10, waiting_on: 5, decision: 15 };
/** A call or a payment is minutes, not half an hour. */
const QUICK = /^(call|phone|ring|message|text|whatsapp|email|mail|pay|recharge)\b(?!.*\d)/i;
function itemMinutes(i: Item): { minutes: number; guessed: boolean } {
  if (i.fit?.minutes || i.fit?.vague) return { minutes: Math.max(5, Math.min(600, estimateMinutes(i))), guessed: !i.fit.minutes };
  if (QUICK.test(i.title)) return { minutes: 10, guessed: true };
  const t = `${i.title} ${i.original_text ?? ""}`;
  return { minutes: Math.max(5, /\d+\s*(min|hour|hr)/i.test(t) ? guessMinutes(t) : SMALL[i.type] ?? guessMinutes(i.title)), guessed: true };
}

const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.hypot((a.lat - b.lat) * 111_000, (a.lng - b.lng) * 111_000 * Math.cos((a.lat * Math.PI) / 180));

interface State { input: DayInput; view: Layout; stored: StoredPlan | null; approvedAt: string | null; done: number; isToday: boolean; routines: Map<string, Routine>; items: Map<string, Item> }

const nowFor = (day: string, ctx: Ctx) => (day === localDate(ctx.now, ctx.tz) ? ctx.now : zonedInstant(day, "00:01", ctx.tz));

async function readState(db: Db, day: string, ctx: Ctx, calendar: CalEvent[]): Promise<State> {
  const today = localDate(ctx.now, ctx.tz);
  const isToday = day === today;
  const at = nowFor(day, ctx);
  const [{ day: times, routines, past, plan, paused, offWork }, [log], goals] = await Promise.all([
    planned(db, { tz: ctx.tz, now: at }),
    db.query<{ plan: unknown; approved_at: string | null }>(`select plan, approved_at from day_log where day = $1`, [day]),
    db.query<{ id: string; title: string }>(`select id, title from goals where status = 'focus'`),
  ]);
  const wd = (["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const)[new Date(`${day}T00:00:00Z`).getUTCDay()]!;
  const midnight = zonedInstant(day, "00:00", ctx.tz).getTime();
  const mins = (iso: string) => Math.round((Date.parse(iso) - midnight) / 60_000);
  const mine = routines.filter((r) => r.days.includes(wd) && !paused.has(r.id));
  const routineItems = routines.map((r) => r.item_id).filter((x): x is string => !!x);
  const [rows, ofRoutines] = await Promise.all([
    db.query<Item & { lat: number | null; lng: number | null; place_name: string | null; place_kind: string | null }>(
      `select i.*, p.lat, p.lng, p.name as place_name, p.kind as place_kind from items i left join places p on p.id = i.place_id and p.deleted_at is null
       where i.deleted_at is null and not i.someday and not (i.id = any($3::uuid[]))
         and ((i.type = 'event' and i.status in ('active','doing') and i.event_start < ($1::date + 1)::timestamp at time zone $2 and coalesce(i.event_end, i.event_start + interval '1 hour') > $1::date::timestamp at time zone $2)
           or (i.type <> 'event' and i.status in ('active','doing','done') and (i.due_date = $1::date or (i.remind_at at time zone $2)::date = $1::date)))
       order by i.created_at`, [day, ctx.tz, routineItems]),
    db.query<Item>(`select * from items where id = any($1::uuid[])`, [routineItems]),
  ]);
  const byItem = new Map(ofRoutines.map((i) => [i.id, i]));
  const goalOf = new Map(goals.map((g) => [g.id, g.title]));

  const blocks: PlanBlock[] = offWork ? [] : plan.filter((r) => r.kind === "block" && r.days.includes(wd) && !paused.has(r.id))
    .map((r) => ({ id: r.id, kind: "work" as const, title: r.title, from: toMin(r.time), to: toMin(r.time) + r.minutes }));
  const seen = new Set<string>();
  const addEvent = (id: string, title: string, start: string, end: string | null | undefined, place: string | null, itemId: string | null) => {
    const from = Math.max(0, mins(start));
    const to = Math.min(1440, end && Date.parse(end) > Date.parse(start) ? mins(end) : mins(start) + 60);
    // The same dinner in LifeOS and the phone's calendar is one dinner.
    const k = `${title.toLowerCase().trim()}|${from}`;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || seen.has(k)) return;
    seen.add(k);
    blocks.push({ id, kind: "event", title, from, to, place, itemId });
  };
  for (const i of rows) if (i.type === "event" && i.event_start) addEvent(i.id, i.title, i.event_start, i.event_end, i.place, i.id);
  calendar.forEach((e, n) => { if (!e.allDay && Number.isFinite(Date.parse(e.start)) && Date.parse(e.start) < midnight + 86_400_000 && Date.parse(e.end ?? e.start) >= midnight) addEvent(`cal${n}`, e.title, e.start, e.end, e.location && !/https?:|zoom|meet\b|teams|online|webex/i.test(e.location) ? e.location : null, null); });

  const spots: { id: string; lat: number; lng: number }[] = [];
  const spotOf = (i: (typeof rows)[number]): string | null => {
    if (i.lat != null && i.lng != null) {
      const here = { lat: i.lat, lng: i.lng };
      const near = spots.find((s) => metres(s, here) < 2000);
      if (near) return near.id;
      spots.push({ id: `at${spots.length}`, ...here });
      return spots.at(-1)!.id;
    }
    return i.place ? `in:${i.place.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()}` : null;
  };
  const stored = readStored(log?.plan);
  const things: PlanThing[] = [];
  let done = 0;
  for (const r of mine) {
    if (r.kind !== "routine") continue;
    const state = past.get(r.id)?.today ?? null;
    if (state === "done") done++;
    if (state) continue;
    const item = r.item_id ? byItem.get(r.item_id) : null;
    const title = item?.title ?? r.title;
    const last = r.link === "journal";
    const moved = stored?.slots.find((x) => x.key === `routine:${r.id}` && x.pinned);
    things.push({
      key: `routine:${r.id}`, kind: "routine", id: r.id, itemId: r.item_id, title, minutes: Math.max(5, r.minutes), guessed: false, pillar: r.pillar,
      energy: item?.fit?.energy ?? null, part: r.needs_when && r.part === "any" ? partFor(title) : r.part,
      prefer: r.needs_when ? null : toMin(r.time), fixedAt: !moved && r.at && !r.needs_when ? toMin(r.at) : null,
      soft: r.priority === "must" ? 0 : r.priority === "should" ? 1 : 3, goal: r.goal_id ? goalOf.get(r.goal_id) ?? null : null,
      out: false, shop: false, spot: null, place: null, work: false, last,
    });
  }
  for (const i of rows) {
    if (i.type === "event") continue;
    if (i.status === "done") { done++; continue; }
    const home = i.place_kind === "home" || /^(home|ghar)$/i.test(i.place ?? "");
    const out = goesOut(i, home);
    const own = i.remind_at && localDate(new Date(i.remind_at), ctx.tz) === day ? mins(i.remind_at) : null;
    things.push({
      key: `item:${i.id}`, kind: "item", id: i.id, itemId: i.id, title: i.title, ...itemMinutes(i), pillar: i.pillar,
      energy: i.fit?.energy ?? null, part: partFor(i.title), prefer: null, fixedAt: own,
      soft: own != null ? 0 : i.goal_id && goalOf.has(i.goal_id) ? 1 : 2, goal: i.goal_id ? goalOf.get(i.goal_id) ?? null : null,
      out, shop: out && OUTSIDE.test(i.title), spot: out ? spotOf(i) : null, place: i.place_name ?? i.place, work: !out && looksLikeOffice(i.title, i.pillar, i.fit?.needs ?? []), last: false,
    });
  }

  const length = new Map((stored?.slots ?? []).map((s) => [s.key, s.minutes]));
  for (const t of things) if (t.kind === "routine" && length.has(t.key)) t.minutes = length.get(t.key)!;
  const wake = toMin(times.wake);
  const shut = toMin(times.shutdown);
  const input: DayInput = { things, blocks, saved: stored?.slots ?? [], wake, end: shut > wake ? shut : 1439, now: isToday ? mins(ctx.now.toISOString()) : null };
  // Running late: the rest is laid out again from now. What they placed by hand, or are in the middle of, stays.
  if (behind(input) >= LATE_MIN) input.saved = input.saved.filter((s) => s.pinned || s.from <= input.now!);
  return {
    input, view: layOut(input), stored, approvedAt: stored ? log?.approved_at ?? null : null, done, isToday,
    routines: new Map(routines.map((r) => [r.id, r])), items: new Map([...rows, ...ofRoutines].map((i) => [i.id, i])),
  };
}

function readStored(raw: unknown): StoredPlan | null {
  const p = raw as Partial<StoredPlan> | null;
  if (!p || p.v !== 1 || !Array.isArray(p.slots)) return null;
  return { v: 1, slots: p.slots.filter((s) => typeof s?.key === "string" && Number.isFinite(s.from) && Number.isFinite(s.minutes)).map((s) => ({ key: s.key, from: s.from, minutes: s.minutes, pinned: !!s.pinned })) };
}

async function cutsFor(db: Db, day: string, s: State, ctx: Ctx): Promise<PlanCut[]> {
  const drop = findCuts(s.input, s.view);
  if (!drop.length) return [];
  const pick = drop.some((t) => t.kind === "item") ? await roomiestDay(db, day, { tz: ctx.tz, now: nowFor(day, ctx) }) : null;
  const today = localDate(ctx.now, ctx.tz);
  let n = 0, day3: string | null = null;
  return drop.map((t) => {
    // Together where there's room, so it's one thing to remember.
    if (t.kind === "item" && n++ % 3 === 0) day3 = pick!();
    const to = t.kind === "item" ? day3 : null;
    return { key: t.key, title: t.title, minutes: t.minutes, to, toLabel: to ? dayLabel(to, today) : "its next day" };
  });
}

async function toView(db: Db, day: string, s: State, ctx: Ctx): Promise<PlanView> {
  const { input, view } = s;
  const today = localDate(ctx.now, ctx.tz);
  const cuts = await cutsFor(db, day, s, ctx);
  const v = verdict(input, view, cuts.map((c) => ({ title: c.title, to: c.toLabel })));
  const now = input.now ?? -1;
  const rows: PlanRow[] = [
    ...input.blocks.filter((b) => b.to > now).map((b): PlanRow & { f: number } => ({
      f: b.from, key: null, kind: b.kind, id: b.id, itemId: b.itemId ?? null, title: b.title, from: toTime(b.from), to: toTime(b.to), minutes: b.to - b.from, guessed: b.id === WORK_ID, pillar: null, place: b.place ?? null, fixed: true, pinned: false, clash: false,
    })),
    ...view.meals.map((m) => ({ f: m.from, key: null, kind: "meal" as const, id: null, itemId: null, title: m.title, from: toTime(m.from), to: toTime(m.to), minutes: m.to - m.from, guessed: false, pillar: null, place: null, fixed: false, pinned: false, clash: false })),
    ...view.placed.map((p) => ({
      f: p.from, key: p.thing.key, kind: p.thing.kind, id: p.thing.id, itemId: p.thing.itemId, title: p.thing.title, from: toTime(p.from), to: toTime(p.to), minutes: p.thing.minutes, guessed: p.thing.guessed,
      pillar: p.thing.pillar, place: p.thing.place, fixed: p.thing.fixedAt != null, pinned: p.pinned, clash: p.clash,
    })),
  ].sort((a, b) => a.f - b.f || b.minutes - a.minutes).map(({ f: _f, ...r }) => r);
  const gone = s.approvedAt ? missed({ ...input, saved: s.stored!.slots }) : [];
  return {
    day, label: dayLabel(day, today), isToday: s.isToday, locked: !!s.approvedAt, touched: !!s.stored?.slots.length,
    ...v, left: view.unplaced.length ? 0 : view.left, wake: toTime(input.wake), end: toTime(input.end), rows,
    out: view.unplaced.map((t) => ({ key: t.key, itemId: t.itemId, title: t.title, minutes: t.minutes, guessed: t.guessed, pillar: t.pillar })),
    cuts, why: view.placed.length > 2 ? reasons(view) : [], better: betterOrder(input, view),
    late: lateNote(input, gone, cuts, v.level),
    count: { total: input.things.length + s.done, done: s.done, timed: input.things.filter((t) => t.fixedAt != null).length },
  };
}

function lateNote(input: DayInput, gone: { key: string; from: number }[], cuts: PlanCut[], level: Level): PlanView["late"] {
  if (!gone.length || input.now == null || input.now >= input.end) return null;
  const by = input.now - Math.min(...gone.map((g) => g.from));
  if (by < LATE_MIN) return null;
  // Hours later it isn't "late", it's simply not done, or not ticked.
  const title = (k: string) => input.things.find((t) => t.key === k)!.title;
  const headline = by <= LONG_AGO ? `Running ${span(Math.round(by / 5) * 5)} late` : gone.length === 1 ? `${title(gone[0]!.key)} is still open` : `${gone.length} things still open from earlier`;
  const line = cuts.length ? `Move ${cutsText(cuts.map((c) => ({ title: c.title, to: c.toLabel })))} and you still stop by ${toTime(input.end)}.`
    : level === "over" ? "Not everything fits any more. Pick what can wait." : "It all still fits. The times below start from now.";
  return { headline, line: by >= 60 ? `${line} If you did some of it, tick that first.` : line };
}

export async function planView(db: Db, day: string, ctx: Ctx, calendar: CalEvent[] = []): Promise<PlanView> {
  return toView(db, day, await readState(db, day, ctx, calendar), ctx);
}

// ---------------------------------------------------------------- changing it

export type PlanChange =
  | { op: "move"; key: string; at: string }
  | { op: "length"; key: string; minutes: number }
  /** To another day, or no day at all. A routine only lets this day go. */
  | { op: "day"; key: string; to: string | null }
  | { op: "new"; title: string; at?: string | null; minutes?: number | null }
  /** Magnus's own order again, or the rest of today from now. */
  | { op: "reorder" }
  | { op: "fit" }
  | { op: "lock" };

export interface PlanUndo {
  plan: StoredPlan | null; approvedAt: string | null;
  items: { id: string; dueDate: string | null; remindAt: string | null; fit: Fit | null }[];
  routines: string[]; created: string[];
  /** How the change left all of this. Undo only works while it still stands. */
  after: string;
}
export class PlanMovedOn extends Error { constructor() { super("The plan has changed since, so this can't be undone."); } }
export interface ChangeResult { view: PlanView; undo: PlanUndo; /** What happened, in a few words. */ did: string }

async function save(db: Db, day: string, plan: StoredPlan | null, approvedAt: string | null) {
  await db.query(
    `insert into day_log (day, plan, approved_at) values ($1, $2::jsonb, $3)
     on conflict (user_id, day) do update set plan = excluded.plan, approved_at = excluded.approved_at, updated_at = now()`,
    [day, plan ? JSON.stringify(plan) : null, approvedAt],
  );
}

/** What's laid out now, kept as it stands. A routine made shorter stays short even while it has no spot. */
const slotsOf = (l: Layout, was: SavedSlot[]): SavedSlot[] => [
  ...l.placed.map((p) => ({ key: p.thing.key, from: p.from, minutes: p.thing.minutes, pinned: p.pinned })),
  ...l.unplaced.filter((t) => t.kind === "routine" && was.some((s) => s.key === t.key)).map((t) => ({ key: t.key, from: -1, minutes: t.minutes, pinned: false })),
];

/** One plan change or undo at a time for each person, on any day. Two at once could read the same plan, or wait on each other's rows. */
const oneAtATime = (db: Db) => db.query(`select pg_advisory_xact_lock(hashtextextended('plan:' || lifeos_uid()::text, 0))`);

/** A mark of everything an undo would write over, as it is now. Holds those rows until the transaction ends, so an edit made at the same moment is either seen or waits. */
async function standing(db: Db, day: string, u: PlanUndo): Promise<string> {
  const log = await db.query(`select plan, approved_at from day_log where day = $1 for update`, [day]);
  const items = await db.query(`select id, due_date, remind_at, fit from items where id = any($1::uuid[]) order by id for update`, [u.items.map((i) => i.id)]);
  const made = await db.query(`select id, title, status, due_date, remind_at, fit, deleted_at from items where id = any($1::uuid[]) order by id for update`, [u.created]);
  const marks = await db.query(`select routine_id, state from routine_log where day = $1 and routine_id = any($2::uuid[]) order by routine_id for update`, [day, u.routines]);
  return createHash("sha256").update(JSON.stringify([log, items, made, marks])).digest("hex");
}

export async function changePlan(db: Db, day: string, changes: PlanChange[], ctx: Ctx, calendar: CalEvent[] = []): Promise<ChangeResult> {
  return db.transaction(async (tx) => {
    await oneAtATime(tx);
    const first = await readState(tx, day, ctx, calendar);
    const undo: PlanUndo = { plan: first.stored, approvedAt: first.approvedAt, items: [], routines: [], created: [], after: "" };
    const did: string[] = [];
    const today = localDate(ctx.now, ctx.tz);
    let locked = !!first.approvedAt;
    // From the first change on, everything else stays where they saw it.
    let slots = slotsOf(first.view, first.stored?.slots ?? []);
    const keep = (id: string, i: Item | null | undefined) => { if (i && !undo.items.some((x) => x.id === id)) undo.items.push({ id, dueDate: i.due_date, remindAt: i.remind_at, fit: i.fit }); };
    const setSlot = (s: SavedSlot) => { slots = [...slots.filter((x) => x.key !== s.key), s]; };
    const things = new Map(first.input.things.map((t) => [t.key, t]));

    const toDay = async (t: PlanThing, to: string | null, label?: string) => {
      if (t.kind === "routine") {
        const item = t.itemId ? await getItem(tx, t.itemId) : null;
        if (t.itemId) keep(t.itemId, item);
        // Its next ring may still be today's: only the day being planned is let go. ringFromPlan quietens the morning itself.
        if (day === today || (item?.remind_at && localDate(new Date(item.remind_at), ctx.tz) === day)) await markRoutine(tx, t.id, "skipped", { tz: ctx.tz, now: nowFor(day, ctx) });
        else await tx.query(`insert into routine_log (routine_id, day, state) values ($1, $2, 'skipped') on conflict (routine_id, day) do update set state = excluded.state`, [t.id, day]);
        undo.routines.push(t.id);
        did.push(`${t.title} is off ${dayLabel(day, today)}`);
      } else {
        const item = await getItem(tx, t.id);
        if (!item) return;
        keep(t.id, item);
        // One date per thing: a reminder goes along, at the same time of day.
        // Off any day, only a reminder for this day goes with it.
        const rings = !!item.remind_at && (!!to || localDate(new Date(item.remind_at), ctx.tz) === day);
        const remindAt = item.remind_at && to ? zonedInstant(to, localTime(new Date(item.remind_at), ctx.tz), ctx.tz).toISOString() : null;
        await updateItem(tx, t.id, { dueDate: to, ...(rings ? { remindAt } : {}) }, item);
        did.push(to ? `${t.title} moved to ${label ?? dayLabel(to, today)}` : `${t.title} has no day now`);
      }
      slots = slots.filter((s) => s.key !== t.key);
      things.delete(t.key);
    };

    for (const c of changes) {
      if (c.op === "lock") { locked = true; if (!did.length) did.push(`${first.isToday ? "Today" : dayLabel(day, today).replace(/^./, (x) => x.toUpperCase())} is locked in`); continue; }
      if (c.op === "reorder") { slots = slots.filter((s) => s.from < 0); did.push("Back to Magnus's order"); continue; }
      if (c.op === "fit") {
        const cuts = await cutsFor(tx, day, first, ctx);
        const said = did.length;
        for (const cut of cuts) { const t = things.get(cut.key); if (t) await toDay(t, cut.to); }
        did.splice(said);
        if (cuts.length) did.push(`Moved ${cutsText(cuts.map((c) => ({ title: c.title, to: c.toLabel })))}`);
        slots = slots.filter((s) => s.pinned);
        continue;
      }
      if (c.op === "new") {
        const title = c.title.trim();
        const at = c.at ? toMin(c.at) : null;
        const item = await createItem(tx, { type: "todo", title, originalText: title, dueDate: day, source: "app", fit: c.minutes ? { minutes: c.minutes } : null });
        undo.created.push(item.id);
        if (at != null) setSlot({ key: `item:${item.id}`, from: at, minutes: itemMinutes(item).minutes, pinned: true });
        did.push(`${title} added${at != null ? ` at ${toTime(at)}` : ""}`);
        continue;
      }
      const t = things.get(c.key);
      if (!t) continue;
      if (c.op === "day") { if (c.to !== day) await toDay(t, c.to); continue; }
      if (c.op === "length") {
        const was = slots.find((s) => s.key === t.key);
        t.minutes = c.minutes;
        if (was) setSlot({ ...was, minutes: c.minutes });
        else if (t.kind === "routine") setSlot({ key: t.key, from: -1, minutes: c.minutes, pinned: false });
        // Remembered for the task, so it's never guessed again. A routine is only shorter today.
        if (t.kind === "item") { const item = await getItem(tx, t.id); keep(t.id, item); if (item) await updateItem(tx, t.id, { fit: { ...(item.fit ?? {}), minutes: c.minutes } }, item); }
        did.push(`${t.title} takes ${span(c.minutes)}`);
        continue;
      }
      const from = Math.min(1435, toMin(c.at));
      setSlot({ key: t.key, from, minutes: t.minutes, pinned: true });
      if (t.fixedAt != null && t.itemId) { keep(t.itemId, await getItem(tx, t.itemId)); await ringAt(tx, t.itemId, day, from, ctx); }
      did.push(`${t.title} at ${toTime(from)}`);
    }

    await save(tx, day, slots.length || locked ? { v: 1, slots } : null, locked ? first.approvedAt ?? ctx.now.toISOString() : null);
    let after = await readState(tx, day, ctx, calendar);
    // A locked day is kept whole, so the next thing added doesn't shuffle it.
    if (locked) {
      await save(tx, day, { v: 1, slots: slotsOf(after.view, slots) }, after.approvedAt ?? ctx.now.toISOString());
      for (const p of after.view.placed) {
        const item = p.thing.itemId ? after.items.get(p.thing.itemId) : null;
        if (p.thing.kind !== "routine" || !item?.remind_at || Date.parse(item.remind_at) === zonedInstant(day, toTime(p.from), ctx.tz).getTime()) continue;
        if (localDate(new Date(item.remind_at), ctx.tz) !== day) continue;
        keep(item.id, item);
        await ringAt(tx, item.id, day, p.from, ctx);
      }
      after = await readState(tx, day, ctx, calendar);
    }
    undo.after = await standing(tx, day, undo);
    return { view: await toView(tx, day, after, ctx), undo, did: did.length ? `${did.slice(0, 3).join(". ")}${did.length > 3 ? `, and ${did.length - 3} more` : ""}.` : "Nothing changed." };
  });
}

/** A thing with a reminder rings when the plan says. A repeat only moves this once. */
async function ringAt(db: Db, itemId: string, day: string, from: number, ctx: Ctx) {
  const item = await getItem(db, itemId);
  if (!item) return;
  const at = zonedInstant(day, toTime(from), ctx.tz).toISOString();
  const repeat = await recurringFor(db, itemId);
  if (!repeat) { await updateItem(db, itemId, { remindAt: at, ...(item.due_date ? { dueDate: day } : {}) }, item); return; }
  if (!item.remind_at || localDate(new Date(item.remind_at), ctx.tz) !== day) return;
  await db.query(`update comebacks set next_at = $2, updated_at = now() where id = $1`, [repeat.id, at]);
  await db.query(`update items set remind_at = $2, updated_at = now() where id = $1`, [itemId, at]);
}

/** A locked day's routines ring at their planned times, and one left out doesn't ring. Run once the night's repeats have moved on to today. */
export async function ringFromPlan(db: Db, day: string, ctx: Ctx): Promise<void> {
  const off = await db.query<{ item_id: string }>(`select r.item_id from routine_log l join routines r on r.id = l.routine_id where l.day = $1 and l.state = 'skipped' and r.item_id is not null`, [day]);
  for (const { item_id } of off) {
    const [item, repeat] = [await getItem(db, item_id), await recurringFor(db, item_id)];
    if (repeat && item?.remind_at && localDate(new Date(item.remind_at), ctx.tz) === day) await advanceRecurring(db, repeat, ctx.tz, ctx.now, false);
  }
  const s = await readState(db, day, ctx, []);
  if (!s.approvedAt) return;
  for (const slot of s.stored!.slots) {
    const t = s.input.things.find((x) => x.key === slot.key);
    if (slot.from >= 0 && t?.kind === "routine" && t.itemId) await ringAt(db, t.itemId, day, slot.from, ctx);
  }
}

export async function undoPlan(db: Db, day: string, u: PlanUndo, ctx: Ctx, calendar: CalEvent[] = []): Promise<PlanView> {
  return db.transaction(async (tx) => {
    await oneAtATime(tx);
    if (await standing(tx, day, u) !== u.after) throw new PlanMovedOn();
    for (const id of u.created) await softDelete(tx, id);
    for (const id of u.routines) {
      if (day === localDate(ctx.now, ctx.tz)) await markRoutine(tx, id, null, ctx);
      else await tx.query(`delete from routine_log where routine_id = $1 and day = $2`, [id, day]);
    }
    for (const i of u.items) {
      await tx.query(`update items set due_date = $2, remind_at = $3, fit = $4::jsonb, updated_at = now() where id = $1`, [i.id, i.dueDate, i.remindAt, i.fit ? JSON.stringify(i.fit) : null]);
      if (i.remindAt) await tx.query(`update comebacks set next_at = $2, updated_at = now() where item_id = $1 and kind = 'recurring' and status = 'active'`, [i.id, i.remindAt]);
    }
    await save(tx, day, u.plan, u.plan ? u.approvedAt : null);
    return toView(tx, day, await readState(tx, day, ctx, calendar), ctx);
  });
}

/** For the morning brief: one line when the day holds more than fits. */
export async function overfullLine(db: Db, day: string, tz: string): Promise<string | null> {
  const start = (await dayTimes(db)).wake;
  const v = await planView(db, day, { tz, now: zonedInstant(day, start, tz) });
  return v.level === "over" ? `${v.headline}.${v.cuts.length ? " Open Today to make it fit." : ""}` : null;
}

// ---------------------------------------------------------------- in chat

/** "Plan my day", "schedule tomorrow": nothing else in the message, so the plan itself is the answer. */
export function asksForPlan(text: string | null | undefined): "today" | "tomorrow" | null {
  const t = (text ?? "").toLowerCase().replace(/[.?!,]+/g, " ").replace(/\s+/g, " ").trim();
  const m = t.match(/^(?:(?:hey|ok|okay|please|magnus|can you|could you|lets|let's|let us|help me|i want to|to) )*(?:plan|schedule|organi[sz]e|arrange|sort)(?: out)?(?: (?:my|the))?(?: (?:whole|entire))? (day|today|tomorrow|day today|day tomorrow|kal|aaj)(?:'s (?:day|schedule))?(?: for (today|tomorrow))?(?: please| magnus)*$/);
  if (!m) return null;
  return /tomorrow|kal/.test(`${m[1]} ${m[2] ?? ""}`) ? "tomorrow" : "today";
}

export interface PlanCard { kind: "plan"; day: string; label: string; headline: string; line: string | null; level: Level; locked: boolean; rows: { from: string; title: string }[]; more: number }
export function planCard(v: PlanView): PlanCard {
  const mine = v.rows.filter((r) => r.key || r.kind === "event");
  return { kind: "plan", day: v.day, label: v.label, headline: v.headline, line: v.line, level: v.level, locked: v.locked, rows: mine.slice(0, 5).map((r) => ({ from: r.from, title: r.title })), more: Math.max(0, mine.length - 5) };
}

/** Today in a line for Magnus: the same verdict the app shows. */
export async function planLine(db: Db, ctx: Ctx, calendar: CalEvent[]): Promise<string> {
  const v = await planView(db, localDate(ctx.now, ctx.tz), ctx, calendar);
  return `Today, counting events and to-dos: ${v.headline}.${v.line ? ` ${v.line}` : ""}`;
}
