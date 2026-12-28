import type { Db } from "../db/db.js";
import { localTime, nextOccurrence, userTimeZone, zonedInstant, type Repeat } from "./comebacks.js";
import { addDays, daysBetween, localDate } from "./time.js";
import type { ModeKind } from "./types.js";

/**
 * Life modes: vacation, sick, crunch, low mood, minimum viable day. A mode pauses what doesn't fit, quiets
 * the nagging, and ends by itself. It can start later ("Goa from Friday"). One at a time.
 *
 * Whether a mode has started pausing things, and which items the person kept on or paused by hand, is in
 * app_meta under mode:<id>, so modes need no table change.
 */
export interface Mode {
  id: string;
  kind: ModeKind;
  starts_on: string;
  ends_on: string;
  place: string | null;
  note: string | null;
  ended_at: string | null;
  created_at: string;
}

interface ModeState { begun: boolean; keep: string[]; hold: string[] }
const KEY = "mode:";

/** An open item, with what decides whether a mode pauses it. */
export interface Holdable {
  id: string; type: string; title: string; pillar: string | null; list: string | null; due_date: string | null; remind_at: string | null; url: string | null;
  /** The repeat, when it comes back. */
  rule: Repeat | null;
  /** Magnus picked the date; nobody asked for that day. */
  guessed: boolean;
}

/** Medicines, doctors and bills go on in every mode, whatever they were saved as. */
const NEVER_HELD = new RegExp(
  "\\b(doctors?|dr|dentist|hospital|clinic|medicines?|meds?|medication|tablets?|pills?|capsules?|vitamins?|insulin|dose|dawai|dawaai|dawa|davai|physio\\w*|" +
  "therapy|therapist|blood test|lab test|x-?ray|pharmacy|chemist|prescription|check-?up|injection|pay|payment|rent|bills?|emi|premium|insurance|recharge|kiraya|visa|passport|flights?)\\b" +
  "|दवा|डॉक्टर|बिल|किराया", "i",
);
const isJournal = (i: Holdable) => i.url === "lifeos://journal" || /\b(journal(l?ing)?|diary)\b/i.test(i.title);
const isTask = (i: Holdable) => i.type === "todo" || i.type === "follow_up";
/** A real date inside the mode. One Magnus guessed, or one already gone by, can wait. */
const dueInside = (i: Holdable, from: string, to: string) => !!i.due_date && !i.guessed && i.due_date >= from && i.due_date <= to;
const onPillar = (i: Holdable, ...p: string[]) => !!i.pillar && p.includes(i.pillar);

interface ModeRule {
  label: string;
  defaultDays: number;
  maxDays: number;
  /** Routines the mode pauses. Reminders they asked for, monthly things, the journal, medicines and bills are never among them. */
  holdsRoutine: (i: Holdable) => boolean;
  /** One-off things it pauses. Anything with a time they set still rings. */
  holdsItem: (i: Holdable, from: string, to: string) => boolean;
  /** What slipped, person checks and Someday questions wait until it ends. */
  quiet: boolean;
  /** No goal checks: nothing is supposed to move. */
  noGoalCheck: boolean;
  /** Working hours aren't taken. */
  offWork: boolean;
  /** For Magnus, in every message while it's on. */
  guide: string;
}

export const MODE_RULES: Record<ModeKind, ModeRule> = {
  mvd: {
    label: "Minimum viable day", defaultDays: 1, maxDays: 1, quiet: true, noGoalCheck: false, offWork: false,
    holdsRoutine: () => false, holdsItem: () => false, // nothing is paused; Today just shows less
    guide: "Only the essentials today. Don't add to their plate or bring up what slipped.",
  },
  sick: {
    label: "Sick", defaultDays: 3, maxDays: 14, quiet: true, noGoalCheck: true, offWork: true,
    holdsRoutine: () => true,
    holdsItem: (i, from, to) => (i.type === "todo" && onPillar(i, "health", "wisdom")) || (isTask(i) && onPillar(i, "wealth") && !dueInside(i, from, to)),
    guide: "Rest is the plan. Be gentle and brief. Don't push goals, routines or next steps, and don't bring up what slipped. " +
      "New things without a day they gave go after it ends, unless they're about getting well.",
  },
  crunch: {
    label: "Crunch", defaultDays: 5, maxDays: 14, quiet: false, noGoalCheck: false, offWork: false,
    holdsRoutine: (i) => onPillar(i, "wisdom", "joy"),
    holdsItem: (i, _from, to) => (i.type === "todo" && onPillar(i, "wisdom", "joy") && (!i.due_date || i.due_date > to)) || i.type === "idea",
    guide: "Work comes first. Keep replies short and leave Wisdom and Joy goals alone.",
  },
  away: {
    label: "Vacation", defaultDays: 3, maxDays: 60, quiet: true, noGoalCheck: true, offWork: true,
    holdsRoutine: () => true,
    holdsItem: (i, from, to) => i.type === "shopping" || (isTask(i) && onPillar(i, "health", "wealth", "wisdom") && !dueInside(i, from, to)),
    guide: "They're off. Don't bring up work, goals, routines or what slipped unless they do; enjoying it is the point. " +
      "New chores and work without a day they gave go after they're back. Ideas for the trip, food, places and moments are welcome.",
  },
  low_mood: {
    label: "Low mood", defaultDays: 2, maxDays: 7, quiet: true, noGoalCheck: true, offWork: false,
    holdsRoutine: () => false,
    holdsItem: (i, _from, to) => i.type === "todo" && !!i.due_date && i.due_date > addDays(to, 1),
    guide: "Be warm and light. No pushing on goals or next steps, and don't bring up what slipped.",
  },
};

export function heldBack(kind: ModeKind, i: Holdable, from: string, to: string): boolean {
  if (i.type === "event" || i.type === "moment" || NEVER_HELD.test(i.title)) return false;
  const rule = MODE_RULES[kind];
  if (i.rule) return i.type !== "reminder" && i.rule.every !== "month" && !isJournal(i) && rule.holdsRoutine(i);
  return !i.remind_at && rule.holdsItem(i, from, to);
}

/** Minimum viable day can run at most 4 weeks in a row. */
export const MVD_STREAK_CAP = 28;

/** The mode covering a day, begun or still to come. A later start wins, so a planned trip takes over on its day. */
export async function activeMode(db: Db, day: string): Promise<Mode | null> {
  const [m] = await db.query<Mode>(
    `select * from modes where ended_at is null and starts_on <= $1 and ends_on >= $1 order by starts_on desc, created_at desc limit 1`,
    [day],
  );
  return m ?? null;
}

/** The next one planned, for "Vacation from Friday". */
export async function nextMode(db: Db, today: string): Promise<Mode | null> {
  const [m] = await db.query<Mode>(`select * from modes where ended_at is null and starts_on > $1 order by starts_on, created_at desc limit 1`, [today]);
  return m ?? null;
}

/** Days a mode covered: nothing on them counts as missed. A planned one cancelled before it began never counted. */
export async function modeDays(db: Db, from: string, to: string, tz: string): Promise<Set<string>> {
  const rows = await db.query<{ starts_on: string; ends_on: string }>(
    `select starts_on, ends_on from modes where starts_on <= $2 and ends_on >= $1
       and (ended_at is null or (ended_at at time zone $3)::date >= starts_on)`, [from, to, tz],
  );
  const days = new Set<string>();
  for (const r of rows) for (let d = r.starts_on < from ? from : r.starts_on; d <= r.ends_on && d <= to; d = addDays(d, 1)) days.add(d);
  return days;
}

const said = (m: Mode) => `${MODE_RULES[m.kind].label}${m.place ? ` in ${m.place}` : ""}`;

/** For Magnus: what's on, how to behave, and what's planned. Null when there's nothing. */
export function describeMode(mode: Mode | null, next: Mode | null = null): string | null {
  const planned = next ? `Planned: ${said(next)}, ${next.starts_on} to ${next.ends_on}.` : null;
  if (!mode) return planned;
  return [`${said(mode)} until ${mode.ends_on}. ${MODE_RULES[mode.kind].guide}`, planned].filter(Boolean).join(" ");
}

export class ModeError extends Error {}

/** Everything open that a mode could pause. */
async function holdables(db: Db): Promise<Holdable[]> {
  return db.query<Holdable>(
    `select i.id, i.type, i.title, i.pillar, i.list, i.due_date, i.remind_at, i.url, c.rule,
       exists (
         select 1 from captures cap, jsonb_array_elements(case when jsonb_typeof(cap.result -> 'cards') = 'array' then cap.result -> 'cards' else '[]'::jsonb end) k
         where cap.id = i.capture_id and k -> 'item' ->> 'id' = i.id::text and k ->> 'whenGuessed' = 'true'
           and i.due_date is not null and k -> 'item' ->> 'due_date' = i.due_date::text
       ) as guessed
     from items i left join comebacks c on c.item_id = i.id and c.kind = 'recurring' and c.status = 'active'
     where i.deleted_at is null and i.status in ('active','doing') and not i.someday
     order by i.remind_at nulls last, i.due_date nulls last, i.created_at`,
  );
}

const held = (all: Holdable[], kind: ModeKind, from: string, to: string, s: Pick<ModeState, "keep" | "hold">) =>
  all.filter((i) => !s.keep.includes(i.id) && (s.hold.includes(i.id) || heldBack(kind, i, from, to)));

export interface PreviewItem { id: string; title: string; routine: boolean; pillar: string | null; due: string | null }
/** What a mode would pause, and what would still come up while it's on, before it starts. */
export async function previewMode(db: Db, kind: ModeKind, from: string, to: string, tz: string): Promise<{ pauses: PreviewItem[]; stays: PreviewItem[] }> {
  const all = await holdables(db);
  const gone = new Set(held(all, kind, from, to, { keep: [], hold: [] }).map((i) => i.id));
  const day = (i: Holdable) => (i.remind_at ? localDate(new Date(i.remind_at), tz) : i.due_date);
  const view = (i: Holdable): PreviewItem => ({ id: i.id, title: i.title, routine: !!i.rule, pillar: i.pillar, due: i.rule ? null : day(i) });
  const routinesFirst = (a: Holdable, b: Holdable) => Number(!!b.rule) - Number(!!a.rule);
  return {
    pauses: all.filter((i) => gone.has(i.id)).sort(routinesFirst).map(view),
    stays: all.filter((i) => !gone.has(i.id) && i.type !== "event" && (i.rule || (!!day(i) && day(i)! >= from && day(i)! <= to))).sort(routinesFirst).map(view),
  };
}

/** Ids a mode that covers `day` will pause but hasn't yet, so tomorrow's brief leaves them out tonight. */
export async function heldSoon(db: Db, mode: Mode | null): Promise<Set<string>> {
  if (!mode) return new Set();
  const [s] = await db.query<{ value: ModeState }>(`select value from app_meta where key = $1`, [KEY + mode.id]);
  if (!s || s.value.begun) return new Set();
  return new Set(held(await holdables(db), mode.kind, mode.starts_on, mode.ends_on, s.value).map((i) => i.id));
}

const saveState = (db: Db, id: string, s: ModeState) => db.query(
  `insert into app_meta (key, value) values ($1, $2::jsonb) on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`,
  [KEY + id, JSON.stringify(s)],
);

/** Pause what the mode holds back. Runs once per mode, whoever gets there first (a job or the app). */
async function begin(db: Db, mode: Mode): Promise<string[]> {
  const [s] = await db.query<{ value: ModeState }>(
    `insert into app_meta (key, value) values ($1, '{"begun":true,"keep":[],"hold":[]}'::jsonb)
     on conflict (user_id, key) do update set value = app_meta.value || '{"begun":true}'::jsonb, updated_at = now()
       where app_meta.value ->> 'begun' is distinct from 'true'
     returning value`,
    [KEY + mode.id],
  );
  if (!s) return [];
  const ids = held(await holdables(db), mode.kind, mode.starts_on, mode.ends_on, s.value).map((i) => i.id);
  if (ids.length) {
    await db.query(
      `update items set status = 'paused', pause_reason = 'mode', paused_at = now(), updated_at = now(),
         pause_note = $2, resume_trigger = $3::jsonb
       where id = any($1)`,
      [ids, `${MODE_RULES[mode.kind].label} until ${mode.ends_on}`, JSON.stringify({ kind: "mode_end", modeId: mode.id })],
    );
  }
  return ids;
}

export interface StartOptions {
  /** A later day plans it. Today or earlier starts it now. */
  startsOn?: string; endsOn?: string; place?: string; note?: string;
  /** Items the person chose to keep on, or to pause as well, whatever the mode's own rule says. */
  keep?: string[]; hold?: string[];
}

/**
 * Turn a mode on, now or from a later day. Starting now ends the current one and pauses what the new one
 * holds back, with a resume trigger on this mode ending. pausedIds for a planned one is what it will pause.
 */
export async function startMode(
  db: Db, today: string, kind: ModeKind, opts: StartOptions = {},
): Promise<{ mode: Mode; pausedIds: string[]; replaced: Mode | null; cancelled: Mode[] }> {
  const rule = MODE_RULES[kind];
  const startsOn = opts.startsOn && opts.startsOn > today ? opts.startsOn : today;
  const endsOn = opts.endsOn ?? addDays(startsOn, rule.defaultDays - 1);
  if (endsOn < startsOn) throw new ModeError("A mode can't end before it starts.");
  if (daysBetween(startsOn, endsOn) + 1 > rule.maxDays) {
    throw new ModeError(`${rule.label} can last at most ${rule.maxDays} day${rule.maxDays > 1 ? "s" : ""}.`);
  }
  if (kind === "mvd") {
    const streak = await mvdStreak(db, today);
    if (streak >= MVD_STREAK_CAP) {
      throw new ModeError("Minimum viable day has run 4 weeks in a row. Time to rebalance goals instead.");
    }
  }
  const later = startsOn > today;
  return db.transaction(async (tx) => {
    // New dates for a planned trip replace the old ones. Falling sick today doesn't cancel Friday's trip.
    const cancelled = await tx.query<Mode>(
      `update modes set ended_at = now() where ended_at is null and starts_on > $1 and starts_on <= $3 and ends_on >= $2 and (kind = $4 or $5) returning *`,
      [today, startsOn, endsOn, kind, later],
    );
    const replaced = later ? null : await activeMode(tx, today);
    const woken = replaced ? await release(tx, replaced, today) : [];
    const [mode] = await tx.query<Mode>(
      `insert into modes (kind, starts_on, ends_on, place, note) values ($1,$2,$3,$4,$5) returning *`,
      [kind, startsOn, endsOn, opts.place ?? null, opts.note ?? null],
    );
    const state: ModeState = { begun: false, keep: opts.keep ?? [], hold: opts.hold ?? [] };
    await saveState(tx, mode!.id, state);
    const pausedIds = later
      ? held(await holdables(tx), kind, startsOn, endsOn, state).map((i) => i.id)
      : await begin(tx, mode!);
    if (replaced) await catchUp(tx, woken.filter((id) => !pausedIds.includes(id)), replaced, today);
    return { mode: mode!, pausedIds, replaced, cancelled };
  });
}

/** Close the mode's row and wake what it paused, dates untouched. */
async function release(db: Db, mode: Mode, today: string): Promise<string[]> {
  await db.query(
    `update modes set ended_at = now(), ends_on = case when starts_on > $2::date then ends_on else least(ends_on, $2::date) end
     where id = $1 and ended_at is null`,
    [mode.id, today],
  );
  const rows = await db.query<{ id: string }>(
    `update items set status = case when progress is null then 'active' else 'doing' end,
       pause_reason = null, pause_note = null, resume_trigger = null, paused_at = null, updated_at = now()
     where status = 'paused' and resume_trigger->>'kind' = 'mode_end' and resume_trigger->>'modeId' = $1
     returning id`,
    [mode.id],
  );
  return rows.map((r) => r.id);
}

/** How many held-back to-dos land on each day once they're back. */
export const BACK_PER_DAY = 3;

/**
 * Coming back must not mean a pile of overdue things. Routines go to their next time; what fell due while
 * the mode was on spreads over the next days, a few a day. What had slipped before it stays as it was.
 */
async function catchUp(db: Db, ids: string[], mode: Mode, today: string, now = new Date()): Promise<void> {
  if (!ids.length) return;
  const [tz, rows] = await Promise.all([
    userTimeZone(db),
    db.query<{ id: string; due_date: string | null; remind_at: string | null; rule: Repeat | null; comeback_id: string | null }>(
      `select i.id, i.due_date, i.remind_at, c.rule, c.id as comeback_id
       from items i left join comebacks c on c.item_id = i.id and c.kind = 'recurring' and c.status = 'active'
       where i.id = any($1) and coalesce((i.remind_at at time zone (select time_zone from users where id = lifeos_uid()))::date, i.due_date) < $2::date
       order by coalesce(i.remind_at, i.due_date::timestamptz)`, [ids, today],
    ),
  ]);
  // The day it is where they are can already be past `today` in a test or a late job: never schedule behind it.
  const from = new Date(Math.max(zonedInstant(today, "00:00", tz).getTime() - 1000, localDate(now, tz) === today ? now.getTime() : 0));
  let n = 0;
  for (const r of rows) {
    if (r.rule) {
      const next = nextOccurrence(r.rule, from, tz);
      await db.query(`update comebacks set next_at = $2, updated_at = now() where id = $1`, [r.comeback_id, next.toISOString()]);
      await db.query(
        `update items set remind_at = $2, due_date = case when due_date is null then null else $3::date end, updated_at = now() where id = $1`,
        [r.id, next.toISOString(), localDate(next, tz)],
      );
      continue;
    }
    const was = r.remind_at ? localDate(new Date(r.remind_at), tz) : r.due_date!;
    if (was < mode.starts_on) continue;
    let day = addDays(today, Math.floor(n++ / BACK_PER_DAY));
    let at = r.remind_at ? zonedInstant(day, localTime(new Date(r.remind_at), tz), tz) : null;
    if (at && at.getTime() <= from.getTime()) { day = addDays(day, 1); at = zonedInstant(day, localTime(at, tz), tz); }
    await db.query(
      `update items set due_date = case when due_date is null then null else $2::date end, remind_at = $3, updated_at = now() where id = $1`,
      [r.id, day, at?.toISOString() ?? null],
    );
  }
}

/** End a mode (by hand or on expiry), or cancel one that hasn't begun. Items it paused come back. */
export async function endMode(db: Db, modeId: string, today: string): Promise<{ resumedIds: string[] }> {
  const [mode] = await db.query<Mode>(`select * from modes where id = $1`, [modeId]);
  if (!mode) return { resumedIds: [] };
  const resumedIds = await release(db, mode, today);
  await catchUp(db, resumedIds, mode, today);
  return { resumedIds };
}

/** Undo of ending or replacing a mode: it's on (or planned) again, with the dates and choices it had. */
export async function restoreMode(db: Db, was: Pick<Mode, "id" | "ends_on">, today: string): Promise<void> {
  if (was.ends_on < today) return;
  await db.query(`update modes set ended_at = null, ends_on = $2 where id = $1`, [was.id, was.ends_on]);
  await db.query(`update app_meta set value = value || '{"begun":false}'::jsonb, updated_at = now() where key = $1`, [KEY + was.id]);
  await rollModes(db, today);
}

/** Modes that ran out end, and a planned one whose day has come begins. One read when there's nothing to do. */
export async function rollModes(db: Db, today: string): Promise<string[]> {
  const open = await db.query<Mode & { begun: boolean }>(
    `select m.*, coalesce(a.value ->> 'begun', 'false') = 'true' as begun from modes m left join app_meta a on a.key = 'mode:' || m.id::text
     where m.ended_at is null and m.starts_on <= $1 order by m.starts_on desc, m.created_at desc`, [today],
  );
  const current = open.find((m) => m.ends_on >= today) ?? null;
  const over = open.filter((m) => m !== current);
  if (!over.length && (!current || current.begun)) return [];
  return db.transaction(async (tx) => {
    const woken: string[] = [];
    for (const m of over) woken.push(...(await endMode(tx, m.id, today)).resumedIds);
    const paused = current && !current.begun ? await begin(tx, current) : [];
    return woken.filter((id) => !paused.includes(id));
  });
}

/** How many days in a row, up to and including yesterday, were minimum viable days. */
export async function mvdStreak(db: Db, today: string): Promise<number> {
  const rows = await db.query<{ starts_on: string; ends_on: string }>(
    `select starts_on, ends_on from modes where kind = 'mvd' and starts_on >= $1 order by starts_on`,
    [addDays(today, -60)],
  );
  const days = new Set<string>();
  for (const r of rows) for (let d = r.starts_on; d <= r.ends_on; d = addDays(d, 1)) days.add(d);
  let n = 0;
  for (let d = addDays(today, -1); days.has(d); d = addDays(d, -1)) n++;
  return n;
}
