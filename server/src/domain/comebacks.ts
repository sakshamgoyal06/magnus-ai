import type { Db } from "../db/db.js";
import { syncPathOfItem, syncPaths } from "./path.js";
import { changeStatus, getItem } from "./items.js";
import { activeMode, heldSoon, MODE_RULES, type Mode } from "./modes.js";
import { resolvePerson } from "./people.js";
import { clearRoutineItem, logRoutineItem, overfullLine, tickDay } from "./routines.js";
import { addDays, localDate } from "./time.js";
import type { Item } from "./types.js";

/**
 * Comebacks: how filed things come back.
 *
 * - recurring: "remind me every morning". The item stays one item; its remind_at moves to the next
 *   time after each one (Done, or the night sweep if it went by untouched). The phone's ordinary
 *   reminder fires it, so old app versions get repeats too.
 * - before_event: a nudge ahead of each timed event that day, with anything to bring up with the
 *   people in it.
 * - person: "next time I see Maa, ask about the recipe". Rides on anything with that person, shows in
 *   chat when they come up, and gets a gentle check of its own if a week goes by.
 * - someday: one "still want this?" a day in the morning brief, each Someday item at most monthly.
 *
 * Pings are a day's planned phone nudges. Things the person asked for at a time (their reminders,
 * repeats included) always ring and use the budget first; Magnus's own nudges get what is left of
 * PING_BUDGET, and the rest fold into the morning brief. The brief itself is not counted.
 */

export const PING_BUDGET = 4;
export const BRIEF_MAX_LINES = 5;
export const EVENT_LEAD_MIN = 60;
/** A person reminder with nothing that brought it up gets its own check after this many days. */
export const PERSON_CHECK_DAYS = 7;
/** A Someday item is asked about at most this often, and not in its first two weeks. */
export const SOMEDAY_EVERY_DAYS = 30;
const SOMEDAY_MIN_AGE_DAYS = 14;
const PERSON_CHECK_TIME = "13:00";

export const REPEAT_EVERY = ["day", "weekday", "weekend", "week", "month"] as const;
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface Repeat {
  every: (typeof REPEAT_EVERY)[number];
  /** For every: week, which days ("every Monday and Thursday"). */
  on?: Weekday[] | null;
  /** For every: month, which day of the month; 31 means the last day in short months. */
  day_of_month?: number | null;
  /** Local time, HH:MM. */
  time: string;
}

export interface Comeback {
  id: string;
  item_id: string | null;
  person_id: string | null;
  kind: "recurring" | "before_event" | "person" | "someday";
  rule: Record<string, unknown>;
  status: "active" | "stopped" | "done";
  next_at: string | null;
  last_fired_at: string | null;
  fired_count: number;
  acted_count: number;
  created_at: string;
  updated_at: string;
}

export type PingKind = "brief" | "before_event" | "person" | "someday" | "overdue";
export type PingState = "planned" | "folded" | "done" | "later" | "stopped" | "opened" | "missed";

export interface Ping {
  id: string;
  comeback_id: string | null;
  item_id: string | null;
  day: string;
  at: string;
  kind: PingKind;
  key: string;
  title: string;
  body: string | null;
  url: string | null;
  state: PingState;
  acted_at: string | null;
}

// ---------------------------------------------------------------- time helpers

/** Offset of a zone from UTC at an instant, in ms. */
function zoneOffset(at: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(at));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(at / 1000) * 1000;
}

/** The instant a local day and time in a zone happen. */
export function zonedInstant(day: string, time: string, tz: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const guess = Date.UTC(y!, m! - 1, d!, hh ?? 0, mm ?? 0);
  let at = guess - zoneOffset(guess, tz);
  at = guess - zoneOffset(at, tz);
  return new Date(at);
}

export function localTime(at: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
}

const weekdayOf = (day: string): Weekday => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]!;
const lastDayOfMonth = (day: string) => {
  const d = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.getUTCDate();
};

export function repeatMatches(rule: Repeat, day: string): boolean {
  const wd = weekdayOf(day);
  switch (rule.every) {
    case "day": return true;
    case "weekday": return wd !== "sat" && wd !== "sun";
    case "weekend": return wd === "sat" || wd === "sun";
    case "week": return (rule.on ?? []).includes(wd);
    case "month": {
      const want = Math.min(rule.day_of_month ?? 1, lastDayOfMonth(day));
      return Number(day.slice(8, 10)) === want;
    }
  }
}

/** The first time the rule happens strictly after `after`. */
export function nextOccurrence(rule: Repeat, after: Date, tz: string): Date {
  let day = localDate(after, tz);
  for (let i = 0; i < 400; i++, day = addDays(day, 1)) {
    if (!repeatMatches(rule, day)) continue;
    const at = zonedInstant(day, rule.time, tz);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error("Repeat never happens");
}

/** Fill the gaps in a repeat the model or the app sent, from the first reminder time if there is one. */
export function normalizeRepeat(r: Partial<Repeat> & { every: Repeat["every"] }, firstAt: Date | null, tz: string): Repeat {
  const time = /^\d{1,2}:\d{2}$/.test(r.time ?? "") ? r.time!.padStart(5, "0") : firstAt ? localTime(firstAt, tz) : "09:00";
  const out: Repeat = { every: r.every, time };
  if (r.every === "week") {
    const on = (r.on ?? []).filter((d): d is Weekday => (WEEKDAYS as readonly string[]).includes(d));
    out.on = on.length ? [...new Set(on)] : [weekdayOf(localDate(firstAt ?? new Date(), tz))];
  }
  if (r.every === "month") {
    out.day_of_month = Math.min(31, Math.max(1, r.day_of_month ?? Number(localDate(firstAt ?? new Date(), tz).slice(8, 10))));
  }
  return out;
}

/** "every day at 08:00", "weekdays at 09:30", "Mon, Thu at 19:00", "the 1st of each month at 10:00". */
export function describeRepeat(r: Repeat): string {
  const when = r.every === "day" ? "every day"
    : r.every === "weekday" ? "weekdays"
    : r.every === "weekend" ? "weekends"
    : r.every === "week" ? (r.on ?? []).map((d) => d[0]!.toUpperCase() + d.slice(1)).join(", ")
    : `the ${ordinal(r.day_of_month ?? 1)} of each month`;
  return `${when} at ${r.time}`;
}
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

export async function userTimeZone(db: Db): Promise<string> {
  const [u] = await db.query<{ time_zone: string }>(`select time_zone from users where id = lifeos_uid()`);
  return u?.time_zone || "Asia/Kolkata";
}

// ---------------------------------------------------------------- recurring

export async function recurringFor(db: Db, itemId: string): Promise<Comeback | null> {
  const [c] = await db.query<Comeback>(
    `select * from comebacks where item_id = $1 and kind = 'recurring' and status = 'active' limit 1`, [itemId],
  );
  return c ?? null;
}

/**
 * Make an item repeat. Its remind_at becomes the next time (keeping a future time they gave);
 * an existing repeat on the item is replaced.
 */
export async function setRepeat(db: Db, itemId: string, repeat: Partial<Repeat> & { every: Repeat["every"] }, tz: string, now = new Date()) {
  const item = await getItem(db, itemId);
  if (!item) return null;
  const firstAt = item.remind_at ? new Date(item.remind_at) : null;
  const rule = normalizeRepeat(repeat, firstAt, tz);
  const next = firstAt && firstAt.getTime() > now.getTime() && repeatMatches(rule, localDate(firstAt, tz)) && localTime(firstAt, tz) === rule.time
    ? firstAt : nextOccurrence(rule, now, tz);
  await db.query(`update comebacks set status = 'stopped', updated_at = now() where item_id = $1 and kind = 'recurring' and status = 'active'`, [itemId]);
  const [comeback] = await db.query<Comeback>(
    `insert into comebacks (item_id, kind, rule, next_at) values ($1, 'recurring', $2::jsonb, $3) returning *`,
    [itemId, JSON.stringify(rule), next.toISOString()],
  );
  const [updated] = await db.query<Item>(
    `update items set remind_at = $2, status = case when status in ('done','dropped') then 'active' else status end,
       completed_at = null, updated_at = now() where id = $1 returning *`,
    [itemId, next.toISOString()],
  );
  return { comeback: comeback!, item: updated!, rule };
}

export async function stopRepeat(db: Db, itemId: string): Promise<boolean> {
  const rows = await db.query(
    `update comebacks set status = 'stopped', updated_at = now() where item_id = $1 and kind = 'recurring' and status = 'active' returning id`, [itemId],
  );
  return rows.length > 0;
}

/**
 * The next time after "Done". Done covers the whole local day, so a 9:00 daily marked at 8:00 or at
 * 21:00 both come back tomorrow. On a day the rule doesn't fall on, a coming time was done early: skip it.
 * `day` is the day it was done for: last night, when 22:30 is ticked at 00:30, so tonight still comes.
 */
export function nextAfterDone(rule: Repeat, remindAt: string | null, now: Date, tz: string, day = localDate(now, tz)): Date {
  if (day < localDate(now, tz)) return nextOccurrence(rule, now, tz);
  const today = day;
  const endOfToday = new Date(zonedInstant(addDays(today, 1), "00:00", tz).getTime() - 1);
  const early = remindAt && !repeatMatches(rule, today) && Date.parse(remindAt) > endOfToday.getTime();
  return nextOccurrence(rule, early ? new Date(remindAt) : endOfToday, tz);
}

/**
 * A repeat already marked done today and not due again today. The item stays active, so its
 * completed_at (when they last did it) is what says so.
 */
export function doneForToday(item: Pick<Item, "completed_at" | "remind_at">, now: Date, tz: string): boolean {
  if (!item.completed_at) return false;
  const today = localDate(now, tz);
  return localDate(new Date(item.completed_at), tz) === today && (!item.remind_at || localDate(new Date(item.remind_at), tz) > today);
}

/** Just after midnight, a repeat already ticked for last night: tapping again must not use up tonight's. */
function doneForLastNight(item: Pick<Item, "completed_at">, c: Comeback, now: Date, tz: string): boolean {
  const today = localDate(now, tz);
  return !!item.completed_at && !!c.last_fired_at && localDate(new Date(item.completed_at), tz) === today
    && tickDay(c.last_fired_at, now, tz) < today;
}

/** Move a repeating item on to its next time. `acted`: they marked it done (rather than it going by), for `day`. */
export async function advanceRecurring(db: Db, c: Comeback, tz: string, now: Date, acted: boolean, day = localDate(now, tz)): Promise<Item | null> {
  const item = c.item_id ? await getItem(db, c.item_id) : null;
  if (!item || item.deleted_at) {
    await db.query(`update comebacks set status = 'done', updated_at = now() where id = $1`, [c.id]);
    return null;
  }
  const rule = c.rule as unknown as Repeat;
  const next = acted ? nextAfterDone(rule, item.remind_at, now, tz, day)
    : nextOccurrence(rule, item.remind_at && new Date(item.remind_at).getTime() > now.getTime() ? new Date(item.remind_at) : now, tz);
  await db.query(
    `update comebacks set next_at = $2, last_fired_at = $3, fired_count = fired_count + 1,
       acted_count = acted_count + $4, updated_at = now() where id = $1`,
    [c.id, next.toISOString(), (item.remind_at ?? now.toISOString()), acted ? 1 : 0],
  );
  const [row] = await db.query<Item>(
    `update items set remind_at = $2, status = case when status = 'paused' and pause_reason = 'mode' then status else 'active' end, completed_at = $3,
       due_date = case when due_date is null then null else $4::date end, updated_at = now() where id = $1 returning *`,
    [item.id, next.toISOString(), acted ? now.toISOString() : null, localDate(next, tz)],
  );
  return row ?? null;
}

const sameDay = (at: string | null | undefined, day: string, tz: string) => !!at && localDate(new Date(at), tz) === day;
const endOf = (day: string, tz: string) => zonedInstant(day, "23:59", tz).toISOString();

/** When something ticked for an earlier day counts as done: late that day. Null when it's for today. */
export async function pastDayDone(db: Db, day: string | undefined, now = new Date()): Promise<string | null> {
  if (!day) return null;
  const tz = await userTimeZone(db);
  return day < localDate(now, tz) ? endOf(day, tz) : null;
}

/**
 * Ticked for a day that is over, from Close the day. It counts for that day only: a next time already
 * waiting (today's, say) stays exactly where it is.
 */
async function doneForPastDay(db: Db, c: Comeback, item: Item, day: string, tz: string, now: Date): Promise<Item | null> {
  const before = await db.query(
    `select 1 from routine_log l join routines r on r.id = l.routine_id where r.item_id = $1 and l.day = $2 and l.state = 'done'`, [item.id, day]);
  if (before.length || sameDay(item.completed_at, day, tz)) return item;
  await logRoutineItem(db, item.id, day, "done");
  if (!item.remind_at || localDate(new Date(item.remind_at), tz) <= day) await advanceRecurring(db, c, tz, now, true, day);
  // Something done since then is the later news, and keeps its time.
  const at = endOf(day, tz);
  const keep = item.completed_at && Date.parse(item.completed_at) > Date.parse(at) ? item.completed_at : at;
  await db.query(`update items set completed_at = $2, updated_at = now() where id = $1`, [item.id, keep]);
  await syncPathOfItem(db, item.id, { tz, now });
  return getItem(db, item.id);
}

/**
 * "Done" on a repeating item means done this time: it comes back at the next time instead of
 * closing. A second Done the same day (another screen, the notification, a queued retry) changes
 * nothing. Returns null when the item doesn't repeat, so the caller closes it as usual.
 */
export async function doneRecurring(db: Db, itemId: string, now = new Date(), forDay?: string): Promise<Item | null> {
  const [c, item, tz] = await Promise.all([recurringFor(db, itemId), getItem(db, itemId), userTimeZone(db)]);
  if (!c) return null;
  if (forDay && item && !item.deleted_at && forDay < localDate(now, tz)) return doneForPastDay(db, c, item, forDay, tz, now);
  if (item && !item.deleted_at && (doneForToday(item, now, tz) || doneForLastNight(item, c, now, tz))) return item;
  const day = tickDay(item?.remind_at ?? null, now, tz);
  await logRoutineItem(db, itemId, day, "done");
  const next = await advanceRecurring(db, c, tz, now, true, day);
  // A goal's daily step moves on to the next one, so the item comes back with a new title.
  return next && await syncPathOfItem(db, itemId, { tz, now }) ? getItem(db, itemId) : next;
}

/** Undo today's "Done" on a repeating item: back to the time it had. Null when there is none to undo. */
export async function reopenRecurring(db: Db, itemId: string, now = new Date(), forDay?: string): Promise<Item | null> {
  const [c, item, tz] = await Promise.all([recurringFor(db, itemId), getItem(db, itemId), userTimeZone(db)]);
  if (c && item && forDay && forDay < localDate(now, tz)) {
    // That day is over, so only the tick goes: the next time it rings stays as it is.
    await clearRoutineItem(db, itemId, forDay);
    if (sameDay(item.completed_at, forDay, tz)) await db.query(`update items set completed_at = null, updated_at = now() where id = $1`, [itemId]);
    await syncPathOfItem(db, itemId, { tz, now });
    return getItem(db, itemId);
  }
  if (!c || !item || !(doneForToday(item, now, tz) || doneForLastNight(item, c, now, tz))) return null;
  const back = c.last_fired_at ?? item.remind_at;
  // The tick may have counted for last night, so clear the day it was logged for.
  await clearRoutineItem(db, itemId, tickDay(back, new Date(item.completed_at!), tz));
  await db.query(
    `update comebacks set next_at = $2, fired_count = greatest(fired_count - 1, 0), acted_count = greatest(acted_count - 1, 0),
       updated_at = now() where id = $1`, [c.id, back],
  );
  const [row] = await db.query<Item>(
    `update items set remind_at = $2, status = 'active', completed_at = null,
       due_date = case when due_date is null then null else $3::date end, updated_at = now() where id = $1 returning *`,
    [itemId, back, back ? localDate(new Date(back), tz) : null],
  );
  if (row && await syncPathOfItem(db, itemId, { tz, now })) return getItem(db, itemId);
  return row ?? null;
}

// ---------------------------------------------------------------- person and someday

/** "Next time I see Maa": tie an item to a person so it comes back when they do. */
export async function bringUpWith(db: Db, itemId: string, said: string) {
  const { person, created } = await resolvePerson(db, said);
  const [existing] = await db.query<Comeback>(
    `select * from comebacks where item_id = $1 and person_id = $2 and kind = 'person' and status = 'active'`, [itemId, person.id],
  );
  const comeback = existing ?? (await db.query<Comeback>(
    `insert into comebacks (item_id, person_id, kind) values ($1, $2, 'person') returning *`, [itemId, person.id],
  ))[0]!;
  await db.query(
    `insert into item_people (item_id, person_id, role) values ($1, $2, 'with') on conflict do nothing`, [itemId, person.id],
  );
  return { comeback, person, createdPerson: created };
}

export interface BringUp { comeback_id: string; item_id: string; person_id: string; person: string; title: string }

/** Open "bring up with" reminders, for chat context and event nudges. */
export async function openBringUps(db: Db, personIds?: string[]): Promise<BringUp[]> {
  return db.query<BringUp>(
    `select c.id as comeback_id, i.id as item_id, p.id as person_id, p.name as person, i.title
     from comebacks c join items i on i.id = c.item_id join people p on p.id = c.person_id
     where c.kind = 'person' and c.status = 'active' and i.deleted_at is null and i.status in ('active','doing')
       and p.deleted_at is null and ($1::uuid[] is null or p.id = any($1::uuid[]))
     order by c.created_at limit 30`,
    [personIds ?? null],
  );
}

// ---------------------------------------------------------------- planning a day

interface Candidate {
  kind: PingKind; key: string; at: Date; title: string; body: string | null; url: string | null;
  itemId: string | null; comebackId: string | null; priority: number;
}

async function briefTime(db: Db): Promise<string> {
  const [s] = await db.query<{ day: { brief?: string } | null }>(`select day from seasons order by created_at desc limit 1`);
  const t = s?.day?.brief;
  return t && /^\d{1,2}:\d{2}$/.test(t) ? t.padStart(5, "0") : "07:30";
}

async function budget(db: Db): Promise<number> {
  const [m] = await db.query<{ value: unknown }>(`select value from app_meta where key = 'ping_budget'`);
  const n = Number(m?.value);
  return Number.isFinite(n) && n >= 0 && n <= 12 ? Math.floor(n) : PING_BUDGET;
}

const dayBounds = (day: string, tz: string) => [zonedInstant(day, "00:00", tz).toISOString(), zonedInstant(addDays(day, 1), "00:00", tz).toISOString()] as const;

/** Reminders that ring at a time they set, on that day. These always ring, and use the budget first. */
async function askedFor(db: Db, day: string, tz: string): Promise<Item[]> {
  const [from, to] = dayBounds(day, tz);
  return db.query<Item>(
    `select * from items where deleted_at is null and status in ('active','doing') and remind_at >= $1 and remind_at < $2 and not quiet order by remind_at`,
    [from, to],
  );
}

async function nudgeCandidates(db: Db, day: string, tz: string, now: Date, mode: Mode | null): Promise<Candidate[]> {
  const [from, to] = dayBounds(day, tz);
  const out: Candidate[] = [];

  // Before events: an hour ahead, with whatever's waiting to be brought up with the people in it.
  const [events, quiet] = await Promise.all([
  db.query<Item>(
    `select * from items where deleted_at is null and status in ('active','doing') and event_start >= $1 and event_start < $2
     order by event_start limit 10`,
    [from, to],
  ),
  // Person reminders that nothing brought up for a week: one gentle check, at lunchtime.
  db.query<BringUp & { last_fired_at: string | null; created_at: string }>(
    `select c.id as comeback_id, i.id as item_id, p.id as person_id, p.name as person, i.title, c.last_fired_at, c.created_at
     from comebacks c join items i on i.id = c.item_id join people p on p.id = c.person_id
     where c.kind = 'person' and c.status = 'active' and i.deleted_at is null and i.status in ('active','doing')
       and coalesce(c.last_fired_at, c.created_at) < $1
     order by coalesce(c.last_fired_at, c.created_at) limit 3`,
    [new Date(zonedInstant(day, PERSON_CHECK_TIME, tz).getTime() - PERSON_CHECK_DAYS * 86_400_000).toISOString()],
  ),
  ]);
  const eventPeople = events.length
    ? await db.query<{ item_id: string; person_id: string }>(`select item_id, person_id from item_people where item_id = any($1::uuid[])`, [events.map((e) => e.id)])
    : [];
  const ups = eventPeople.length ? await openBringUps(db, [...new Set(eventPeople.map((p) => p.person_id))]) : [];
  const usedUps = new Set<string>();
  for (const e of events) {
    const start = new Date(e.event_start!);
    const at = new Date(start.getTime() - EVENT_LEAD_MIN * 60_000);
    const mine = ups.filter((u) => eventPeople.some((p) => p.item_id === e.id && p.person_id === u.person_id) && u.item_id !== e.id);
    mine.forEach((u) => usedUps.add(u.comeback_id));
    const lines = [`At ${localTime(start, tz)}${e.place ? ` · ${e.place}` : ""}`];
    if (mine.length) lines.push(`Bring up: ${mine.slice(0, 3).map((u) => u.title).join("; ")}`);
    out.push({
      kind: "before_event", key: `event:${e.id}`, at: at.getTime() < Date.parse(from) ? new Date(from) : at,
      title: e.title, body: lines.join("\n"), url: `lifeos://item/${e.id}`, itemId: e.id, comebackId: null, priority: 1,
    });
  }

  // On vacation, sick or having a hard time, "still want to bring this up?" can wait.
  for (const q of mode && MODE_RULES[mode.kind].quiet ? [] : quiet) {
    if (usedUps.has(q.comeback_id)) continue;
    out.push({
      kind: "person", key: `person:${q.comeback_id}`, at: zonedInstant(day, PERSON_CHECK_TIME, tz),
      title: `For ${q.person}: ${q.title}`, body: `Still want to bring this up with ${q.person}?`, url: `lifeos://item/${q.item_id}`,
      itemId: q.item_id, comebackId: q.comeback_id, priority: 2,
    });
    break; // one a day
  }
  return out.filter((c) => c.at.getTime() >= Date.parse(from) || c.at.getTime() > now.getTime());
}

/** One Someday item for the brief: the same one all day once picked. */
async function somedayPick(db: Db, day: string, tz: string, at: Date): Promise<{ item: Item; comebackId: string } | null> {
  const [from, to] = dayBounds(day, tz);
  const [picked] = await db.query<Item & { comeback_id: string }>(
    `select i.*, c.id as comeback_id from comebacks c join items i on i.id = c.item_id
     where c.kind = 'someday' and c.next_at >= $1 and c.next_at < $2 and i.deleted_at is null and i.someday and i.status = 'active' limit 1`,
    [from, to],
  );
  if (picked) return { item: picked, comebackId: picked.comeback_id };
  const [item] = await db.query<Item>(
    `select i.* from items i left join comebacks c on c.item_id = i.id and c.kind = 'someday'
     where i.deleted_at is null and i.someday and i.status = 'active' and i.created_at < $1
       and (c.id is null or (c.status = 'active' and coalesce(c.last_fired_at, c.created_at) < $2))
     order by coalesce(c.last_fired_at, i.created_at) limit 1`,
    [new Date(at.getTime() - SOMEDAY_MIN_AGE_DAYS * 86_400_000).toISOString(), new Date(at.getTime() - SOMEDAY_EVERY_DAYS * 86_400_000).toISOString()],
  );
  if (!item) return null;
  const [c] = await db.query<{ id: string }>(
    `insert into comebacks (item_id, kind, next_at, last_fired_at, fired_count) values ($1, 'someday', $2, $2, 1)
     on conflict (item_id) where kind = 'someday'
     do update set next_at = excluded.next_at, last_fired_at = excluded.last_fired_at, fired_count = comebacks.fired_count + 1, updated_at = now()
     returning id`,
    [item.id, at.toISOString()],
  );
  return { item, comebackId: c!.id };
}

export interface Brief { day: string; at: string; title: string; lines: string[]; more: number; /** Nothing to say on a day a mode keeps quiet: no notification. */ silent?: boolean }

const MODE_BRIEF = {
  away: { title: "Enjoy the day", none: "Nothing needs you today." },
  sick: { title: "Rest today", none: "Nothing to do but rest." },
  low_mood: { title: "Go easy today", none: "Nothing pressing. One small kind thing is plenty." },
  mvd: { title: "Just the essentials today", none: "Nothing pressing. Do one small thing and call it a day." },
} as const;

/** The morning brief: at most BRIEF_MAX_LINES short lines, most time-bound first. In a quiet mode, only what has a time or a day. */
export async function buildBrief(db: Db, day: string, tz: string, opts: { folded?: Candidate[]; at?: Date; mode?: Mode | null } = {}): Promise<Brief> {
  const [from, to] = dayBounds(day, tz);
  const mode = opts.mode === undefined ? await activeMode(db, day) : opts.mode;
  const quiet = mode && MODE_RULES[mode.kind].quiet ? MODE_BRIEF[mode.kind as keyof typeof MODE_BRIEF] : null;
  const [briefAt, events, dueRows, [slipped], soon] = await Promise.all([
  opts.at ? null : briefTime(db),
  db.query<Item>(
    `select * from items where deleted_at is null and status in ('active','doing') and event_start >= $1 and event_start < $2 order by event_start limit 6`,
    [from, to],
  ),
  db.query<Item>(
    `select * from items where deleted_at is null and status in ('active','doing') and not someday and type <> 'event'
       and ((remind_at >= $1 and remind_at < $2) or (remind_at is null and due_date = $3::date))
     order by remind_at nulls last, created_at limit 8`,
    [from, to, day],
  ),
  db.query<{ n: number }>(
    `select count(*)::int as n from items where deleted_at is null and status in ('active','doing') and not someday and type <> 'event'
       and coalesce(due_date, (remind_at at time zone $2)::date) < $1::date`,
    [day, tz],
  ),
  heldSoon(db, mode),
  ]);
  const due = dueRows.filter((i) => !soon.has(i.id));
  const at = opts.at ?? zonedInstant(day, briefAt!, tz);
  const lines: string[] = [];
  let more = 0;
  const push = (s: string) => { if (lines.length < BRIEF_MAX_LINES) lines.push(s); else more++; };
  events.slice(0, 2).forEach((e) => push(`${localTime(new Date(e.event_start!), tz)} ${e.title}`));
  more += Math.max(0, events.length - 2);
  due.slice(0, 2).forEach((i) => push(i.remind_at ? `${i.title} (${localTime(new Date(i.remind_at), tz)})` : i.title));
  more += Math.max(0, due.length - 2);
  const tooFull = quiet ? null : await overfullLine(db, day, tz).catch(() => null);
  if (tooFull) push(tooFull);
  for (const f of (opts.folded ?? []).slice(0, 1)) push(f.kind === "before_event" && f.body?.includes("Bring up:") ? `${f.title}: ${f.body.split("\n").pop()}` : f.title);
  if (slipped?.n && !quiet) push(`${slipped.n} slipped. Catch up takes a minute.`);
  // Someday only when there's room: it's the gentlest line.
  const someday = lines.length < BRIEF_MAX_LINES && !quiet && mode?.kind !== "crunch" ? await somedayPick(db, day, tz, at) : null;
  if (someday) push(`Someday: still want “${someday.item.title}”?`);
  const counts = [events.length ? `${events.length} event${events.length > 1 ? "s" : ""}` : null, due.length ? `${due.length} to do` : null].filter(Boolean);
  const title = counts.length ? `Your day: ${counts.join(", ")}` : "Your day is clear";
  if (quiet) {
    return { day, at: at.toISOString(), title: quiet.title, lines: lines.length ? lines : [quiet.none], more, silent: !lines.length };
  }
  return { day, at: at.toISOString(), title, lines: lines.length ? lines : ["Nothing pressing. Pick one thing that matters."], more };
}

/**
 * Plan a day's pings and store them. Safe to run again and again: what already rang or was tapped
 * stays, future ones are re-planned, and a nudge that no longer applies is taken off.
 */
export async function planDay(db: Db, day: string, tz: string, now = new Date()): Promise<{ pings: Ping[]; brief: Brief; budget: number; asked: number }> {
  const mode = await activeMode(db, day);
  const [cap, askedItems, nudges, existing] = await Promise.all([
    budget(db), askedFor(db, day, tz), nudgeCandidates(db, day, tz, now, mode), db.query<Ping>(`select * from pings where day = $1`, [day]),
  ]);
  const asked = askedItems.length;
  const candidates = nudges.sort((a, b) => a.priority - b.priority || a.at.getTime() - b.at.getTime());
  const byKey = new Map(existing.map((p) => [p.key, p]));

  // Rung already (or tapped): fixed, and counted.
  const fired = (p: Ping | undefined) => !!p && p.kind !== "brief" && (p.state !== "planned" && p.state !== "folded" ? true : p.state === "planned" && Date.parse(p.at) <= now.getTime());
  let left = Math.max(0, cap - asked - existing.filter(fired).length);
  const folded: Candidate[] = [];
  const writes: Promise<unknown>[] = [];
  const keep = new Set<string>();
  for (const c of candidates) {
    keep.add(c.key);
    const prev = byKey.get(c.key);
    if (fired(prev)) continue;
    const state: PingState = left > 0 && c.at.getTime() > now.getTime() ? "planned" : "folded";
    if (state === "planned") left--; else folded.push(c);
    if (!samePing(prev, c, state)) writes.push(upsertPing(db, day, c, state));
  }
  await Promise.all(writes);

  const brief = await buildBrief(db, day, tz, { folded, mode });
  const briefAt = new Date(brief.at);
  if (!brief.silent) keep.add("brief");
  const prevBrief = byKey.get("brief");
  if (brief.silent) { /* taken off below if it was planned */ } else if (!prevBrief || (prevBrief.state === "planned" && Date.parse(prevBrief.at) > now.getTime())) {
    const c: Candidate = {
      kind: "brief", key: "brief", at: briefAt, title: brief.title,
      body: [...brief.lines, ...(brief.more ? [`+${brief.more} more`] : [])].join("\n"), url: "lifeos://today?brief=1",
      itemId: null, comebackId: null, priority: 0,
    };
    if (!samePing(prevBrief, c, "planned")) await upsertPing(db, day, c, "planned");
  }

  for (const p of existing) {
    if (!keep.has(p.key) && (p.state === "planned" || p.state === "folded") && Date.parse(p.at) > now.getTime()) {
      await db.query(`delete from pings where id = $1`, [p.id]);
    }
  }
  const pings = await db.query<Ping>(`select * from pings where day = $1 order by at`, [day]);
  return { pings, brief, budget: cap, asked };
}

/** Already stored exactly like this: nothing to write. Most opens change nothing. */
function samePing(p: Ping | undefined, c: Candidate, state: PingState): boolean {
  return !!p && p.state === state && Date.parse(p.at) === c.at.getTime() && p.title === c.title.slice(0, 200)
    && p.body === (c.body?.slice(0, 500) ?? null) && p.url === c.url;
}

async function upsertPing(db: Db, day: string, c: Candidate, state: PingState) {
  await db.query(
    `insert into pings (day, at, kind, key, title, body, url, item_id, comeback_id, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (user_id, day, key) do update set at = excluded.at, title = excluded.title, body = excluded.body,
       url = excluded.url, state = excluded.state`,
    [day, c.at.toISOString(), c.kind, c.key, c.title.slice(0, 200), c.body?.slice(0, 500) ?? null, c.url, c.itemId, c.comebackId, state],
  );
}

/** Today's and tomorrow's pings for the phone to schedule (only ones still to ring). */
export async function upcomingPings(db: Db, today: string, tz: string, now = new Date(), days = 2) {
  const out: Ping[] = [];
  let brief: Brief | null = null;
  for (let i = 0; i < Math.min(Math.max(days, 1), 3); i++) {
    const day = addDays(today, i);
    const plan = await planDay(db, day, tz, now);
    if (i === 0) brief = plan.brief;
    out.push(...plan.pings.filter((p) => p.state === "planned" && Date.parse(p.at) > now.getTime()));
  }
  return { pings: out, brief };
}

// ---------------------------------------------------------------- acting on a ping

export const PING_ACTIONS = ["done", "later", "stop", "opened"] as const;
export type PingAction = (typeof PING_ACTIONS)[number];

/**
 * A tap on a ping. done: handled (a person or Someday thing is closed out: done, or kept for Someday);
 * later: bring it back tomorrow; stop: don't bring it back (a Someday item is dropped); opened: seen.
 */
export async function actOnPing(db: Db, id: string, action: PingAction, now = new Date()): Promise<Ping | null> {
  const [p] = await db.query<Ping>(`select * from pings where id = $1`, [id]);
  if (!p) return null;
  const state: PingState = action === "stop" ? "stopped" : action;
  // A second tap (or a queued retry) changes nothing: the first one already counted. "opened" after a
  // real answer is ignored too.
  if (p.acted_at && (p.state === state || action === "opened")) return p;
  const [row] = await db.query<Ping>(`update pings set state = $2, acted_at = now() where id = $1 returning *`, [id, state]);
  const c = p.comeback_id ? (await db.query<Comeback>(`select * from comebacks where id = $1`, [p.comeback_id]))[0] : null;
  if (c) {
    await db.query(`update comebacks set acted_count = acted_count + 1, last_fired_at = coalesce(last_fired_at, $2), updated_at = now() where id = $1`, [c.id, now.toISOString()]);
    if (c.kind === "person") {
      if (action === "done" && c.item_id) {
        await db.query(`update comebacks set status = 'done', updated_at = now() where id = $1`, [c.id]);
        await changeStatus(db, c.item_id, { action: "done" }).catch(() => {});
      } else if (action === "stop") {
        await db.query(`update comebacks set status = 'stopped', updated_at = now() where id = $1`, [c.id]);
      } else if (action === "later") {
        // Back in a day rather than a week.
        await db.query(`update comebacks set last_fired_at = $2, updated_at = now() where id = $1`,
          [c.id, new Date(now.getTime() - (PERSON_CHECK_DAYS - 1) * 86_400_000).toISOString()]);
      } else {
        await db.query(`update comebacks set last_fired_at = $2, updated_at = now() where id = $1`, [c.id, now.toISOString()]);
      }
    }
    if (c.kind === "someday" && action === "stop" && c.item_id) {
      await db.query(`update comebacks set status = 'stopped', updated_at = now() where id = $1`, [c.id]);
      await changeStatus(db, c.item_id, { action: "drop" }).catch(() => {});
    }
  }
  return row ?? null;
}

// ---------------------------------------------------------------- the night sweep

/**
 * Early each morning: a repeat whose time went by yesterday after the evening sweep (reading at 22:30)
 * moves to its next time, so it rings again tonight instead of sitting in Catch up.
 */
export async function rollOver(db: Db, today: string, tz: string): Promise<number> {
  const rows = await db.query<Comeback>(
    `select c.* from comebacks c join items i on i.id = c.item_id
     where c.kind = 'recurring' and c.status = 'active' and i.deleted_at is null and i.status in ('active','doing')
       and (i.remind_at at time zone $2)::date < $1::date`, [today, tz],
  );
  const dayStart = new Date(zonedInstant(today, "00:00", tz).getTime() - 1000);
  for (const c of rows) await advanceRecurring(db, c, tz, dayStart, false);
  await syncPaths(db, { tz, now: zonedInstant(today, "04:00", tz) });
  return rows.length;
}

/**
 * Once a night: repeats that went by move on to their next time, pings nobody tapped count as
 * missed, comebacks whose item is closed are settled, and tomorrow is planned.
 */
export async function nightlySweep(db: Db, today: string, tz: string, now = new Date()) {
  let advanced = 0;
  const recurring = await db.query<Comeback>(`select * from comebacks where kind = 'recurring' and status = 'active'`);
  for (const c of recurring) {
    const item = c.item_id ? await getItem(db, c.item_id) : null;
    if (!item || item.deleted_at || item.status === "dropped") {
      await db.query(`update comebacks set status = 'done', updated_at = now() where id = $1`, [c.id]);
      continue;
    }
    if (item.status === "paused") continue;
    if (!item.remind_at || Date.parse(item.remind_at) <= now.getTime() || item.status === "done") {
      await advanceRecurring(db, c, tz, now, false);
      advanced++;
    }
  }
  await db.query(
    `update comebacks c set status = 'done', updated_at = now() from items i
     where c.item_id = i.id and c.kind in ('person','someday','before_event') and c.status = 'active'
       and (i.deleted_at is not null or i.status in ('done','dropped'))`,
  );
  // Tomorrow's step (the small one after two missed days) is what the phone should ring with.
  await syncPaths(db, { tz, now });
  const missed = await db.query(
    `update pings set state = 'missed' where day <= $1 and state = 'planned' and at <= $2 and kind <> 'brief' returning id`,
    [today, now.toISOString()],
  );
  const plan = await planDay(db, addDays(today, 1), tz, now);
  return { advanced, missed: missed.length, planned: plan.pings.filter((p) => p.state === "planned").length };
}

/** How often comebacks get acted on (the plan's target is 60%), over the last 30 days. */
export async function comebackStats(db: Db, today: string) {
  const [r] = await db.query<{ rang: number; acted: number; folded: number }>(
    `select count(*) filter (where state not in ('planned','folded'))::int as rang,
            count(*) filter (where state in ('done','later','stopped','opened'))::int as acted,
            count(*) filter (where state = 'folded')::int as folded
     from pings where kind <> 'brief' and day > $1::date - 30 and day <= $1::date`,
    [today],
  );
  const rang = r?.rang ?? 0;
  return { rang, acted: r?.acted ?? 0, folded: r?.folded ?? 0, actedRate: rang ? Math.round(((r?.acted ?? 0) / rang) * 100) : null };
}

export async function listComebacks(db: Db) {
  return db.query<Comeback & { title: string | null; person: string | null }>(
    `select c.*, i.title, p.name as person from comebacks c
     left join items i on i.id = c.item_id left join people p on p.id = c.person_id
     where c.status = 'active' and c.kind in ('recurring','person') and (i.id is null or i.deleted_at is null)
     order by c.kind, c.next_at nulls last, c.created_at`,
  );
}
