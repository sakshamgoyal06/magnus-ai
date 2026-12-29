import type { Db } from "../db/db.js";
import { advanceRecurring, localTime, recurringFor, setRepeat, stopRepeat, zonedInstant, type Repeat, type Weekday } from "./comebacks.js";
import { currentSeason } from "./goals.js";
import { doneAs, syncPathOfItem } from "./path.js";
import { activeMode, MODE_RULES, modeDays } from "./modes.js";
import { changeStatus, createItem, getItem, softDelete, updateItem } from "./items.js";
import {
  checkToday, checkWeek, cleanDays, dayLoad, daysOf, DEFAULT_DAY, describeDays, findTime, guessMinutes, guessPart, partOf, pickDays, placeTime, repeatFor, span, toMin, WEEK, WORKDAYS,
  type DayLoad, type DayTimes, type Part, type Patch, type PlanRoutine, type Priority, type TodayCheck, type WeekCheck,
} from "./rhythm.js";
import { addDays, localDate } from "./time.js";
import type { Item, Pillar } from "./types.js";
import { estimateMinutes } from "./whatNow.js";

/**
 * Routines: gym, reading, journaling, work hours. A `routine` carries a repeating item (comebacks), so the
 * phone rings it, Today shows it and Done means done for today. A `block` is just time that's taken.
 *
 * The repeat on the item is the truth about when it happens: a repeat set or stopped from the item screen
 * or by an older app is picked up here (`syncFromRepeats`), and repeats that never were routines join in.
 */

export interface Routine {
  id: string; title: string; kind: "routine" | "block"; pillar: Pillar | null; part: Part; at: string | null; time: string;
  days: Weekday[]; minutes: number; priority: Priority; remind: boolean; link: "journal" | "work" | null;
  goal_id: string | null; item_id: string | null; needs_when: boolean; status: "active" | "stopped";
  created_at: string; updated_at: string;
}

export interface RoutineInput {
  title: string; kind?: Routine["kind"]; pillar?: Pillar | null; part?: Part | null; at?: string | null; days?: readonly string[] | null;
  /** "3 times a week" with no days named: Magnus picks the roomiest ones. */
  timesPerWeek?: number | null;
  minutes?: number | null; priority?: Priority | null; remind?: boolean | null; link?: Routine["link"]; goalId?: string | null;
  /** The bad-day minimum and fail-safe from the year goal, kept on the item. */
  notes?: string | null;
  /** They were never asked when (an older app): it gets a sensible time, and the app still asks. */
  askWhen?: boolean; source?: "app" | "text" | "voice"; captureId?: string | null; originalText?: string | null;
}
export type RoutinePatch = Partial<Omit<RoutineInput, "source" | "captureId" | "originalText" | "notes" | "askWhen">> & { status?: "active" | "stopped" };

interface Ctx { tz: string; now: Date }

const cols = `id, title, kind, pillar, part, at, time, days, minutes, priority, remind, link, goal_id, item_id, needs_when, status, created_at, updated_at`;
const WORK_ID = "work-hours";

export async function dayTimes(db: Db): Promise<DayTimes> {
  const day = (await currentSeason(db))?.day as Partial<DayTimes> | undefined;
  const ok = (t: string | undefined, d: string) => (t && /^\d{1,2}:\d{2}$/.test(t) ? t.padStart(5, "0") : d);
  return { wake: ok(day?.wake, DEFAULT_DAY.wake), shutdown: ok(day?.shutdown, DEFAULT_DAY.shutdown), workStart: ok(day?.workStart, DEFAULT_DAY.workStart), workEnd: ok(day?.workEnd, DEFAULT_DAY.workEnd) };
}

/** Change when the day starts and ends without starting a new season. */
export async function setDayTimes(db: Db, t: { wake?: string; shutdown?: string }): Promise<DayTimes> {
  const patch = JSON.stringify(Object.fromEntries(Object.entries(t).filter(([, v]) => v)));
  const rows = await db.query(
    `update seasons set day = day || $1::jsonb where id = (select id from seasons order by created_at desc limit 1) returning id`, [patch],
  );
  if (!rows.length) {
    await db.query(`insert into seasons (day) values ('{"wake":"06:30","workStart":"10:00","workEnd":"19:00","brief":"07:30","shutdown":"21:30"}'::jsonb || $1::jsonb)`, [patch]);
  }
  return dayTimes(db);
}

const active = (db: Db) => db.query<Routine>(`select ${cols} from routines where status = 'active' order by time, created_at`);

/**
 * Until they say when they work, the hours from their season setup (or its defaults) stand in on weekdays,
 * so a day never looks emptier than it is. Shown as a guess; saving real work hours replaces it.
 */
function assumedWork(routines: Pick<Routine, "kind" | "link">[], day: DayTimes): PlanRoutine[] {
  if (routines.some((r) => r.kind === "block" && r.link === "work")) return [];
  const minutes = toMin(day.workEnd) - toMin(day.workStart);
  if (minutes <= 0) return [];
  return [{ id: WORK_ID, title: "Work", kind: "block", pillar: "wealth", part: "any", at: day.workStart, time: day.workStart, days: [...WORKDAYS], minutes, priority: "must" }];
}

/** Bring routines and repeating items back in step. Runs before every read, and only writes what changed. */
export async function syncFromRepeats(db: Db): Promise<Routine[]> {
  const [repeats, routines] = await Promise.all([
    db.query<{ item_id: string; rule: Repeat; title: string; pillar: Pillar | null; goal_id: string | null; type: string; minutes: number | null; url: string | null }>(
      `select c.item_id, c.rule, i.title, i.pillar, i.goal_id, i.type, (i.fit->>'minutes')::int as minutes, i.url
       from comebacks c join items i on i.id = c.item_id
       where c.kind = 'recurring' and c.status = 'active' and i.deleted_at is null and i.status <> 'dropped'`,
    ),
    active(db),
  ]);
  let changed = false;
  const byItem = new Map(repeats.map((r) => [r.item_id, r]));
  for (const r of routines) {
    if (r.kind !== "routine") continue;
    const rep = r.item_id ? byItem.get(r.item_id) : undefined;
    const days = rep ? daysOf(rep.rule) : null;
    if (!rep || !days?.length) {
      changed = true;
      await db.query(`update routines set status = 'stopped', updated_at = now() where id = $1`, [r.id]);
      continue;
    }
    const moved = rep.rule.time !== r.time;
    if (moved || days.join() !== cleanDays(r.days).join() || rep.title !== r.title || rep.pillar !== r.pillar) {
      changed = true;
      await db.query(
        `update routines set title = $2, pillar = $7, days = $3, time = $4, at = case when $5 then $4 else at end, part = case when $5 then $6 else part end,
           needs_when = needs_when and not $5, updated_at = now() where id = $1`,
        [r.id, rep.title, days, rep.rule.time, moved, partOf(rep.rule.time), rep.pillar],
      );
    }
  }
  const known = new Set(routines.map((r) => r.item_id));
  for (const rep of repeats) {
    const days = daysOf(rep.rule);
    if (known.has(rep.item_id) || !days?.length) continue;
    changed = true;
    // Nine sharp is what a repeat got when nobody said a time. Goal habits never asked, so ask now.
    const unsaid = rep.rule.time === "09:00" && !!rep.goal_id;
    await db.query(
      `insert into routines (title, pillar, part, at, time, days, minutes, goal_id, item_id, needs_when)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict do nothing`,
      [rep.title, rep.pillar, unsaid ? guessPart(rep.title) : partOf(rep.rule.time), unsaid ? null : rep.rule.time, rep.rule.time, days,
        Math.max(1, Math.min(720, rep.minutes ?? (rep.type === "reminder" ? 5 : guessMinutes(rep.title)))), rep.goal_id, rep.item_id, unsaid],
    );
  }
  return changed ? active(db) : routines;
}

/** Everything active, in step with the repeats. */
export const listRoutines = (db: Db): Promise<Routine[]> => syncFromRepeats(db);

export async function getRoutine(db: Db, id: string): Promise<Routine | null> {
  const [r] = await db.query<Routine>(`select ${cols} from routines where id = $1`, [id]);
  return r ?? null;
}

const looksLikeWork = (r: { kind?: string; title: string }) => r.kind === "block" && /\b(work|office|job|kaam|daftar|shift)\b/i.test(r.title);
const looksLikeJournal = (title: string) => /\b(journal(l?ing)?|diary)\b/i.test(title);

/** The repeating item behind a routine, made or changed to match it. */
async function syncItem(db: Db, r: Routine, ctx: Ctx, extra: Pick<RoutineInput, "notes" | "source" | "captureId" | "originalText"> = {}): Promise<Routine> {
  if (r.kind === "block") {
    if (!r.item_id) return r;
    await changeStatus(db, r.item_id, { action: "drop" }).catch(() => {});
    const [row] = await db.query<Routine>(`update routines set item_id = null where id = $1 returning ${cols}`, [r.id]);
    return row!;
  }
  let itemId = r.item_id;
  const url = r.link === "journal" ? "lifeos://journal" : null;
  if (!itemId || !(await getItem(db, itemId))) {
    itemId = (await createItem(db, {
      type: "todo", title: r.title, pillar: r.pillar, goalId: r.goal_id, source: extra.source ?? "app", notes: extra.notes ?? null,
      captureId: extra.captureId ?? null, originalText: extra.originalText ?? null, url, fit: { minutes: r.minutes } as never,
    })).id;
    await db.query(`update routines set item_id = $2 where id = $1`, [r.id, itemId]);
  } else {
    const item = (await getItem(db, itemId))!;
    await updateItem(db, itemId, { title: r.title, pillar: r.pillar, fit: { ...(item.fit ?? {}), minutes: r.minutes } as never });
  }
  await db.query(`update items set quiet = $2, url = coalesce($3, case when url = 'lifeos://journal' then null else url end), updated_at = now() where id = $1`, [itemId, !r.remind, url]);
  // Already done or let go today: the next one is tomorrow at the earliest, whatever time it moved to.
  const today = localDate(ctx.now, ctx.tz);
  const [logged] = await db.query(`select 1 from routine_log where routine_id = $1 and day = $2`, [r.id, today]);
  const after = logged ? new Date(zonedInstant(addDays(today, 1), "00:00", ctx.tz).getTime() - 1000) : ctx.now;
  const rule = repeatFor(r.days, r.time);
  // Same rule, still running: leave today's reminder where it is, even if it has already rung.
  const current = await recurringFor(db, itemId);
  const same = current && (current.rule as unknown as Repeat).time === rule.time && daysOf(current.rule as unknown as Repeat)?.join() === cleanDays(r.days).join();
  if (!same) await setRepeat(db, itemId, rule, ctx.tz, after);
  return { ...r, item_id: itemId };
}

/** Flexible routines that now sit under something with a fixed time move to the next free time in their part of the day. */
async function makeRoomFor(db: Db, fixed: Routine, ctx: Ctx, day: DayTimes) {
  const all = await active(db);
  const from = toMin(fixed.time), to = from + fixed.minutes;
  for (const r of all) {
    if (r.id === fixed.id || r.kind === "block" || r.at || r.needs_when || !r.days.some((d) => fixed.days.includes(d))) continue;
    if (toMin(r.time) >= to || toMin(r.time) + r.minutes <= from) continue;
    const now = await active(db);
    const time = placeTime({ ...r, at: null }, [...now, ...assumedWork(now, day)], day);
    if (time === r.time) continue;
    const [row] = await db.query<Routine>(`update routines set time = $2, updated_at = now() where id = $1 returning ${cols}`, [r.id, time]);
    await syncItem(db, row!, ctx);
  }
}

export async function createRoutine(db: Db, input: RoutineInput, ctx: Ctx): Promise<Routine> {
  const [existing, day] = await Promise.all([listRoutines(db), dayTimes(db)]);
  const title = input.title.trim();
  const kind = input.kind ?? "routine";
  const minutes = input.minutes ?? guessMinutes(title);
  const link = input.link ?? (looksLikeWork({ kind, title }) ? "work" : kind === "routine" && looksLikeJournal(title) ? "journal" : null);
  // Working hours are one thing: saying them again changes them. (Split shifts: name the second one.)
  const others: PlanRoutine[] = [...existing, ...assumedWork(link === "work" ? [{ kind: "block", link: "work" }] : existing, day)];
  const named = cleanDays(input.days ?? []);
  const days = input.timesPerWeek && input.timesPerWeek < 7
    ? pickDays(input.timesPerWeek, named.length ? named : WEEK, (d) => 2000 - dayLoad(others, d, day).left)
    : named.length ? named : link === "work" ? [...WORKDAYS] : [...WEEK];
  const at = input.at ? input.at.padStart(5, "0") : kind === "block" ? day.workStart : null;
  const part = at ? partOf(at) : input.part ?? guessPart(title);
  const time = placeTime({ id: "new", days, minutes, part, at }, others, day);
  const [row] = await db.query<Routine>(
    `insert into routines (title, kind, pillar, part, at, time, days, minutes, priority, remind, link, goal_id, needs_when)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning ${cols}`,
    [title, kind, input.pillar ?? (link === "journal" ? "wisdom" : link === "work" ? "wealth" : null), part, at, time, days, minutes,
      input.priority ?? (kind === "block" ? "must" : "should"), kind === "routine" && (input.remind ?? true), link, input.goalId ?? null, !!input.askWhen && !input.at && !input.part],
  );
  const made = await syncItem(db, row!, ctx, input);
  if (made.at) await makeRoomFor(db, made, ctx, day);
  return made;
}

/** Where a new routine would land and how full its days would be, without making it. A goal's own routine makes way for its new one. */
export async function tryRoutine(db: Db, r: { days: readonly string[]; minutes: number; part: Part | null; at: string | null; goalId?: string | null }, ctx: Ctx): Promise<{ time: string; days: { day: Weekday; left: number; level: DayLoad["level"] }[] }> {
  const [existing, day] = await Promise.all([listRoutines(db), dayTimes(db)]);
  const others: PlanRoutine[] = [...existing.filter((x) => !r.goalId || x.goal_id !== r.goalId), ...assumedWork(existing, day)];
  const days = cleanDays(r.days);
  const mine: PlanRoutine = { id: "new", title: "", kind: "routine", pillar: null, part: r.part ?? "any", at: r.at?.padStart(5, "0") ?? null, time: "", days, minutes: r.minutes, priority: "should" };
  mine.time = placeTime(mine, others, day);
  return { time: mine.time, days: WEEK.map((d) => { const l = dayLoad([...others, mine], d, day); return { day: d, left: l.left, level: l.level }; }) };
}

export async function updateRoutine(db: Db, id: string, p: RoutinePatch, ctx: Ctx): Promise<Routine | null> {
  const before = await getRoutine(db, id);
  if (!before) return null;
  if (p.status === "stopped") return stopRoutine(db, id);
  const day = await dayTimes(db);
  const others = (await active(db)).filter((r) => r.id !== id);
  const all: PlanRoutine[] = [...others, ...assumedWork([...others, before], day)];
  const next: Routine = {
    ...before,
    status: "active",
    title: p.title?.trim() || before.title,
    kind: p.kind ?? before.kind,
    pillar: p.pillar === undefined ? before.pillar : p.pillar,
    minutes: p.minutes ?? before.minutes,
    priority: p.priority ?? before.priority,
    remind: p.remind ?? before.remind,
    goal_id: p.goalId === undefined ? before.goal_id : p.goalId,
    link: p.link === undefined ? before.link : p.link,
  };
  const named = cleanDays(p.days ?? []);
  if (p.timesPerWeek && p.timesPerWeek < 7) next.days = pickDays(p.timesPerWeek, named.length ? named : WEEK, (d) => 2000 - dayLoad(all, d, day).left);
  else if (named.length) next.days = named;
  const whenSaid = !!p.at || !!p.part;
  if (p.at) { next.at = p.at.padStart(5, "0"); next.part = partOf(next.at); }
  else if (p.part || p.at === null) { next.at = null; next.part = p.part ?? before.part; }
  if (whenSaid) next.needs_when = false;
  // A new part of the day, length or set of days needs a fresh look for a free time; a plain rename doesn't.
  const reshaped = whenSaid || p.at === null || next.minutes !== before.minutes || next.days.join() !== before.days.join();
  if (next.at) next.time = next.at;
  else if (reshaped && !next.needs_when) next.time = placeTime(next, all, day);
  const [row] = await db.query<Routine>(
    `update routines set title=$2, kind=$3, pillar=$4, part=$5, at=$6, time=$7, days=$8, minutes=$9, priority=$10, remind=$11, link=$12,
       goal_id=$13, needs_when=$14, status='active', updated_at=now() where id=$1 returning ${cols}`,
    [id, next.title, next.kind, next.pillar, next.part, next.at, next.time, next.days, next.minutes, next.priority, next.kind === "routine" && next.remind, next.link, next.goal_id, next.needs_when],
  );
  const saved = await syncItem(db, row!, ctx);
  if (saved.at) await makeRoomFor(db, saved, ctx, day);
  return saved;
}

/** Stop a routine: the repeat ends and its item closes. History stays, and it can be started again. */
export async function stopRoutine(db: Db, id: string): Promise<Routine | null> {
  const r = await getRoutine(db, id);
  if (!r) return null;
  const [row] = await db.query<Routine>(`update routines set status = 'stopped', updated_at = now() where id = $1 returning ${cols}`, [id]);
  if (r.item_id) {
    await stopRepeat(db, r.item_id);
    await changeStatus(db, r.item_id, { action: "drop" }).catch(() => {});
  }
  return row!;
}

/** Put a routine back exactly as it was (Undo in chat). */
export async function restoreRoutine(db: Db, was: Routine, ctx: Ctx): Promise<void> {
  if (was.status === "stopped") { await stopRoutine(db, was.id); return; }
  const [row] = await db.query<Routine>(
    `update routines set title=$2, kind=$3, pillar=$4, part=$5, at=$6, time=$7, days=$8, minutes=$9, priority=$10, remind=$11, link=$12,
       goal_id=$13, needs_when=$14, status='active', updated_at=now() where id=$1 returning ${cols}`,
    [was.id, was.title, was.kind, was.pillar, was.part, was.at, was.time, was.days, was.minutes, was.priority, was.remind, was.link, was.goal_id, was.needs_when],
  );
  if (row) await syncItem(db, row, ctx);
}

/** Take back a routine made a moment ago (Undo in chat): it and its item go, as if never said. */
export async function removeRoutine(db: Db, id: string): Promise<void> {
  const r = await stopRoutine(db, id);
  if (r?.item_id) await softDelete(db, r.item_id);
  await db.query(`delete from routines where id = $1`, [id]);
}

/** Find the routine they mean by name: "gym" matches "Gym", "reading" matches "Read 20 pages". */
export function matchRoutine(routines: Routine[], said: string): Routine | null {
  const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const want = norm(said);
  const exact = routines.find((r) => r.id === said || norm(r.title) === want);
  if (exact) return exact;
  const stem = (w: string) => w.replace(/(ing|s)$/, "");
  const words = want.split(" ").filter((w) => w.length > 2).map(stem);
  const hits = routines.filter((r) => { const t = norm(r.title).split(" ").map(stem); return words.length > 0 && words.every((w) => t.includes(w)); });
  return hits.length === 1 ? hits[0]! : null;
}

// ---------------------------------------------------------------- done, let slip, missed

/**
 * Which day a tick counts for: today, except just after midnight, when ticking last night's reading
 * counts for last night.
 */
export function tickDay(remindAt: string | null, now: Date, tz: string): string {
  const today = localDate(now, tz);
  if (!remindAt || Number(localTime(now, tz).slice(0, 2)) >= 4) return today;
  const due = localDate(new Date(remindAt), tz);
  return due === addDays(today, -1) ? due : today;
}

export async function logRoutineItem(db: Db, itemId: string, day: string, state: "done" | "skipped"): Promise<void> {
  await db.query(
    `insert into routine_log (routine_id, day, state) select id, $2, $3 from routines where item_id = $1 and status = 'active'
     on conflict (routine_id, day) do update set state = excluded.state`,
    [itemId, day, state],
  );
}

/** Undo of a tick: the routine isn't done for that day after all. */
export async function clearRoutineItem(db: Db, itemId: string, day: string): Promise<void> {
  await db.query(`delete from routine_log where day = $2 and routine_id in (select id from routines where item_id = $1)`, [itemId, day]);
}

/** Tick, let slip or clear a routine for today. The reminder moves on, or comes back when it's cleared. */
export async function markRoutine(db: Db, id: string, state: "done" | "skipped" | null, ctx: Ctx): Promise<Routine | null> {
  const r = await getRoutine(db, id);
  if (!r) return null;
  const today = localDate(ctx.now, ctx.tz);
  if (state === null) {
    await db.query(`delete from routine_log where routine_id = $1 and day = $2`, [id, today]);
    if (r.item_id) await db.query(`update items set completed_at = null, updated_at = now() where id = $1`, [r.item_id]);
    if (r.item_id && r.status === "active" && r.days.includes(weekdayOf(today))) {
      const at = zonedInstant(today, r.time, ctx.tz).toISOString();
      await db.query(`update comebacks set next_at = $2, updated_at = now() where item_id = $1 and kind = 'recurring' and status = 'active'`, [r.item_id, at]);
      await db.query(`update items set remind_at = $2, status = 'active', updated_at = now() where id = $1`, [r.item_id, at]);
    }
    if (r.item_id) await syncPathOfItem(db, r.item_id, ctx);
    return r;
  }
  const c = r.item_id ? await recurringFor(db, r.item_id) : null;
  const item = r.item_id ? await getItem(db, r.item_id) : null;
  if (c && item?.remind_at && localDate(new Date(item.remind_at), ctx.tz) <= today) await advanceRecurring(db, c, ctx.tz, ctx.now, state === "done");
  await db.query(
    `insert into routine_log (routine_id, day, state) values ($1, $2, $3) on conflict (routine_id, day) do update set state = excluded.state`,
    [id, today, state],
  );
  if (r.item_id) await syncPathOfItem(db, r.item_id, ctx);
  return r;
}

/** They journaled: the Journal routine is done for that day without a tap. */
export async function journaled(db: Db, day: string, tz: string, now: Date): Promise<void> {
  if (day !== localDate(now, tz)) return;
  const rows = await db.query<{ id: string }>(
    `select r.id from routines r where r.link = 'journal' and r.kind = 'routine' and r.status = 'active'
       and not exists (select 1 from routine_log l where l.routine_id = r.id and l.day = $1)`, [day],
  );
  for (const r of rows) await markRoutine(db, r.id, "done", { tz, now });
}

const HISTORY_DAYS = 14;
const weekdayOf = (day: string): Weekday => (["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const)[new Date(`${day}T00:00:00Z`).getUTCDay()]!;

/** The last two weeks for each routine, oldest first: done, skipped, missed, or off (not a day for it, or before it existed). */
async function history(db: Db, routines: Routine[], today: string, tz: string) {
  const from = addDays(today, -HISTORY_DAYS);
  const [rows, off] = await Promise.all([
    db.query<{ routine_id: string; day: string; state: "done" | "skipped" }>(
      `select routine_id, day::text, state from routine_log where day >= $1::date`, [from],
    ),
    modeDays(db, from, today, tz),
  ]);
  const by = new Map(rows.map((r) => [`${r.routine_id}|${r.day}`, r.state]));
  return new Map(routines.map((r) => {
    const born = localDate(new Date(r.created_at), tz);
    let planned = 0, done = 0;
    const strip: ("done" | "skipped" | "missed" | "off")[] = [];
    for (let i = 0; i < HISTORY_DAYS; i++) {
      const d = addDays(from, i);
      const state = by.get(`${r.id}|${d}`);
      // A vacation or sick day isn't a miss.
      const due = d > born && !off.has(d) && r.days.includes(weekdayOf(d));
      if (state === "done") done++;
      // Letting one go on purpose isn't a miss.
      if (state === "done" || (due && state !== "skipped")) planned++;
      strip.push(state ?? (due ? "missed" : "off"));
    }
    return [r.id, { planned, done, strip: strip.slice(-7), today: by.get(`${r.id}|${today}`) ?? null }] as const;
  }));
}

// ---------------------------------------------------------------- the whole picture

export interface RoutineView extends Routine { doneToday: "done" | "skipped" | null; strip: ("done" | "skipped" | "missed" | "off")[]; planned: number; done: number; /** Waiting for a mode (vacation, sick) to end. */ paused: boolean }
export interface Rhythm {
  day: DayTimes;
  /** Work hours assumed from the season setup because they haven't said them. */
  assumedWork: { time: string; end: string; days: Weekday[]; minutes: number } | null;
  routines: RoutineView[];
  check: WeekCheck;
}

async function planned(db: Db, ctx: Ctx) {
  const [day, routines] = await Promise.all([dayTimes(db), listRoutines(db)]);
  const today = localDate(ctx.now, ctx.tz);
  const [past, pausedItems, mode] = await Promise.all([
    history(db, routines, today, ctx.tz),
    db.query<{ id: string }>(`select id from items where status = 'paused' and id = any($1::uuid[])`, [routines.map((r) => r.item_id).filter(Boolean)]),
    activeMode(db, today),
  ]);
  const waiting = new Set(pausedItems.map((i) => i.id));
  const paused = new Set(routines.filter((r) => r.item_id && waiting.has(r.item_id)).map((r) => r.id));
  const work = assumedWork(routines, day);
  const plan: PlanRoutine[] = [...routines.map((r) => ({ ...r, planned: past.get(r.id)!.planned, done: past.get(r.id)!.done })), ...work];
  return { day, routines, past, work, plan, paused, offWork: !!mode && MODE_RULES[mode.kind].offWork };
}

export async function rhythm(db: Db, ctx: Ctx): Promise<Rhythm> {
  const { day, routines, past, work, plan, paused } = await planned(db, ctx);
  const [w] = work;
  const check = checkWeek(plan, day);
  // Something with no time yet isn't in the way of anything: the app asks when instead.
  const unset = new Set(routines.filter((r) => r.needs_when).map((r) => r.id));
  check.suggestions = check.suggestions.filter((s) => !s.patches.length || s.patches.some((p) => !unset.has(p.id)));
  return {
    day,
    assumedWork: w ? { time: w.time, end: day.workEnd, days: w.days, minutes: w.minutes } : null,
    routines: routines.map((r) => { const h = past.get(r.id)!; return { ...r, doneToday: h.today, strip: h.strip, planned: h.planned, done: h.done, paused: paused.has(r.id) }; }),
    check,
  };
}

/** Take one or more of the check's suggestions. Only patches the check itself made are applied. */
export async function applySuggestions(db: Db, ids: string[], ctx: Ctx): Promise<{ applied: string[]; before: Routine[] }> {
  const { check, routines } = await rhythm(db, ctx);
  const applied: string[] = [];
  const before = new Map<string, Routine>();
  for (const s of check.suggestions) {
    if (!ids.includes(s.id) || !s.patches.length) continue;
    for (const p of s.patches as Patch[]) {
      const was = routines.find((r) => r.id === p.id);
      if (!was) continue;
      if (!before.has(p.id)) before.set(p.id, (await getRoutine(db, p.id))!);
      await updateRoutine(db, p.id, { days: p.days, part: p.part, ...(p.at !== undefined ? { at: p.at } : {}), minutes: p.minutes, status: p.status }, ctx);
    }
    applied.push(s.id);
  }
  return { applied, before: [...before.values()] };
}

export interface CalEvent { title: string; start: string; end?: string | null; allDay?: boolean | null }

/** Today for real: routines not yet done, LifeOS and phone events still ahead, and to-dos due. */
export interface TodayRhythm extends TodayCheck {
  blocks: { id: string; title: string; time: string; end: string; assumed: boolean }[];
  routines: { id: string; itemId: string | null; title: string; time: string; minutes: number; state: "done" | "skipped" | null }[];
}
export async function todayRhythm(db: Db, ctx: Ctx, calendar: CalEvent[] = []): Promise<TodayRhythm> {
  const { day, routines, past, plan: normal, paused, offWork } = await planned(db, ctx);
  // Paused routines aren't part of today, and nobody works on vacation or in bed with a fever.
  const plan = normal.filter((r) => !paused.has(r.id) && !(offWork && r.kind === "block" && (r.id === WORK_ID || routines.find((x) => x.id === r.id)?.link === "work")));
  const today = localDate(ctx.now, ctx.tz);
  const wd = weekdayOf(today);
  const from = zonedInstant(today, "00:00", ctx.tz).getTime();
  const mins = (iso: string) => Math.round((Date.parse(iso) - from) / 60_000);
  const mine = plan.filter((r) => r.days.includes(wd) && !past.get(r.id)?.today);
  const routineItems = routines.map((r) => r.item_id).filter(Boolean) as string[];
  const items = await db.query<Item>(
    `select * from items where deleted_at is null and status in ('active','doing') and not someday and not (id = any($3::uuid[]))
       and ((type = 'event' and (event_start at time zone $2)::date = $1::date)
         or (type in ('todo','follow_up') and coalesce(due_date, (remind_at at time zone $2)::date) <= $1::date))`,
    [today, ctx.tz, routineItems],
  );
  const events = items.filter((i) => i.type === "event").map((e) => ({ title: e.title, start: e.event_start!, end: e.event_end }));
  // The same dinner in LifeOS and the phone's calendar is one dinner.
  const seen = new Set(events.map((e) => `${e.title.toLowerCase().trim()}|${mins(e.start)}`));
  for (const e of calendar) if (!e.allDay && Number.isFinite(Date.parse(e.start)) && !seen.has(`${e.title.toLowerCase().trim()}|${mins(e.start)}`)) events.push({ title: e.title, start: e.start, end: e.end ?? null });
  const did = await doneAs(db, today);
  const check = checkToday({
    routines: mine, day, now: mins(ctx.now.toISOString()),
    events: events.map((e) => ({ title: e.title, from: mins(e.start), to: e.end && Date.parse(e.end) > Date.parse(e.start) ? mins(e.end) : mins(e.start) + 60 })),
    tasks: items.filter((i) => i.type !== "event").map((i) => ({ id: i.id, title: i.title, minutes: estimateMinutes(i), hasDeadline: !!i.remind_at })),
  });
  return {
    ...check,
    routines: routines.filter((r) => r.kind === "routine" && r.days.includes(wd) && !paused.has(r.id))
      .map((r) => ({ id: r.id, itemId: r.item_id, title: did.get(r.item_id ?? "")?.[0]?.title ?? r.title, time: r.time, minutes: r.minutes, state: past.get(r.id)?.today ?? null })),
    blocks: plan.filter((r) => r.kind === "block" && r.days.includes(wd)).map((r) => {
      const end = toMin(r.time) + r.minutes;
      return { id: r.id, title: r.title, time: r.time, end: `${String(Math.floor(end / 60) % 24).padStart(2, "0")}:${String(end % 60).padStart(2, "0")}`, assumed: r.id === WORK_ID };
    }),
  };
}

/** Let the softest things go today: routines are skipped, to-dos move to the roomiest of the next six days. */
export async function letSlip(db: Db, things: { kind: "routine" | "item"; id: string }[], ctx: Ctx): Promise<{ movedTo: string | null }> {
  const { plan, day } = await planned(db, ctx);
  const today = localDate(ctx.now, ctx.tz);
  const due = await db.query<{ d: string; n: number }>(
    `select due_date::text as d, count(*)::int as n from items where deleted_at is null and status in ('active','doing') and not someday
       and due_date > $1::date and due_date <= $1::date + 6 group by 1`, [today],
  );
  const load = new Map(due.map((x) => [x.d, x.n]));
  let movedTo: string | null = null;
  for (const t of things) {
    if (t.kind === "routine") { await markRoutine(db, t.id, "skipped", ctx); continue; }
    const item = await getItem(db, t.id);
    if (!item) continue;
    const room = (d: string) => dayLoad(plan, weekdayOf(d), day).left - (load.get(d) ?? 0) * 35;
    const best = [1, 2, 3, 4, 5, 6].map((i) => addDays(today, i)).reduce((a, b) => (room(b) > room(a) + 30 ? b : a));
    load.set(best, (load.get(best) ?? 0) + 1);
    await updateItem(db, t.id, { dueDate: best });
    movedTo = movedTo && movedTo !== best ? "different days" : best;
  }
  return { movedTo };
}

/** The same for something that repeats: free on all of its days. */
export async function freeRepeatTime(db: Db, a: { title: string; minutes: number; days: Weekday[]; part?: Part | null }): Promise<string> {
  const [routines, day] = await Promise.all([listRoutines(db), dayTimes(db)]);
  return placeTime({ id: "new", days: a.days, minutes: a.minutes, part: a.part ?? guessPart(a.title), at: null }, [...routines, ...assumedWork(routines, day)], day);
}

/**
 * A time for a one-off reminder they gave no time for: free, on that day, in the part of the day a thing
 * like this belongs to. Without this everything unsaid piled up at nine in the morning.
 */
export async function freeTimeOn(db: Db, day: string, a: { title: string; minutes: number; part?: Part | null }, ctx: Ctx): Promise<Date> {
  const times = await dayTimes(db);
  const routines = await active(db);
  const wd = weekdayOf(day);
  const taken = await db.query<{ at: string; until: string | null }>(
    `select coalesce(event_start, remind_at) as at, event_end as until from items where deleted_at is null and status in ('active','doing')
       and (coalesce(event_start, remind_at) at time zone $2)::date = $1::date`, [day, ctx.tz],
  );
  const busy: PlanRoutine[] = [...routines, ...assumedWork(routines, times), ...taken.map((t, i): PlanRoutine => ({
    id: `x${i}`, title: "", kind: "block", pillar: null, part: "any", at: null, time: localTime(new Date(t.at), ctx.tz), days: [wd],
    minutes: t.until ? Math.max(5, Math.round((Date.parse(t.until) - Date.parse(t.at)) / 60_000)) : 15, priority: "must",
  }))].filter((r) => r.days.includes(wd));
  // Today: nothing before a quarter of an hour from now.
  if (day === localDate(ctx.now, ctx.tz)) busy.push({ id: "past", title: "", kind: "block", pillar: null, part: "any", at: null, time: "00:00", days: [wd], minutes: Math.min(1439, toMin(localTime(ctx.now, ctx.tz)) + 5), priority: "must" });
  const guess = a.part ?? guessPart(a.title);
  // The end of the working day is when most errands and calls actually happen.
  for (const part of [guess === "any" ? "evening" : guess, "evening", "morning", "afternoon", "any"] as Part[]) {
    const time = findTime({ id: "new", days: [wd], minutes: a.minutes, part }, busy, times);
    if (time) return zonedInstant(day, time, ctx.tz);
  }
  const fallback = zonedInstant(day, times.shutdown, ctx.tz);
  return fallback.getTime() > ctx.now.getTime() ? fallback : new Date(ctx.now.getTime() + 60 * 60_000);
}

/** For the morning brief: one line when the day holds more than fits. */
export async function overfullLine(db: Db, day: string, tz: string): Promise<string | null> {
  const start = (await dayTimes(db)).wake;
  const t = await todayRhythm(db, { tz, now: zonedInstant(day, start, tz) });
  return t.level === "over" ? `Over by ${span(Math.max(5, Math.round(-t.left / 5) * 5))}. Something can slip.` : null;
}

// ---------------------------------------------------------------- for Magnus

/** Their normal week in a few lines, so Magnus can talk about it and see when it's too much. */
export async function describeRhythm(db: Db, ctx: Ctx, opts: { today?: CalEvent[] } = {}): Promise<string> {
  const { day, routines, plan, past, paused } = await planned(db, ctx);
  const check = checkWeek(plan, day);
  const line = (r: PlanRoutine & { needs_when?: boolean }) => {
    const h = past.get(r.id);
    return `- ${r.id === WORK_ID ? "" : `[${r.id}] `}${r.title}: ${describeDays(r.days)}, ${r.time}${r.kind === "block" ? ` for ${span(r.minutes)} (time taken)` : `, ${span(r.minutes)}, ${r.priority}`}` +
      `${r.id === WORK_ID ? " (a guess from setup; they haven't said their hours)" : ""}${r.needs_when ? " (no time chosen yet: ask when)" : ""}${paused.has(r.id) ? " (paused by their mode)" : ""}${h && h.planned >= 4 ? `, done ${h.done} of the last ${h.planned}` : ""}`;
  };
  const t = opts.today ? await todayRhythm(db, ctx, opts.today) : null;
  const today = t ? [`Today, counting events and to-dos: ${t.line}${t.slip.length ? ` Softest things to let go: ${t.slip.map((s) => s.title).join(", ")}.` : ""}`] : [];
  if (!routines.length) return [`Their routines: none yet. Awake ${day.wake} to ${day.shutdown}.`, ...today].join("\n");
  return [
    `Their normal week (awake ${day.wake} to ${day.shutdown}):`,
    ...plan.sort((a, b) => a.time.localeCompare(b.time)).map(line),
    `Free time left per day after meals and getting around: ${check.days.map((d) => `${d.day} ${d.left < 0 ? `OVER by ${span(-d.left)}` : span(d.left)}`).join(", ")}.`,
    ...(check.suggestions.length ? ["What would make it fit:", ...check.suggestions.map((s) => `- ${s.title}: ${s.why}`)] : []),
    ...today,
  ].join("\n");
}

/** One line for the end of a chat reply when a new routine tips days over, or null. */
export function overNote(check: WeekCheck): string | null {
  if (check.level !== "over") return null;
  const first = check.suggestions.find((s) => s.patches.length);
  return `That's more than your days hold. ${check.line}${first ? ` My pick: ${first.title}. The rest is in Routines.` : ""}`;
}
