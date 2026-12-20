import type { Db } from "../db/db.js";
import { onMyMind, type MindItem } from "./mind.js";
import { addDays } from "./time.js";
import type { Item } from "./types.js";

/**
 * The Sunday sweep: five minutes to empty your head for the week. What came in, what's still open
 * (slipped, or with no way back), what's coming back next week, then "anything else on your mind?"
 * and one tap for how clear your mind feels. Kept in app_meta, so it needs no new table.
 */

export interface SweepRecord { week: string; mindClear: number; note: string | null; at: string }

export interface Sweep {
  today: string;
  /** The week this sweep closes: the 7 days ending today. */
  from: string;
  week: {
    captures: number;
    /** Days with at least one capture, out of 7: the number to watch. */
    daysCaptured: number;
    filed: number;
    done: number;
  };
  /** Open things that came in this week and sit further out (later, someday, waiting, with a person). */
  cameIn: MindItem[];
  /** Slipped, and anything with no way back. Done / Push / Drop each. */
  open: MindItem[];
  /** What comes back in the next 7 days, just to glance at. */
  coming: MindItem[];
  /** This week's sweep, if done already, and the last few for the trend. */
  done: SweepRecord | null;
  history: SweepRecord[];
}

const MAX = 15;

export async function weeklySweep(db: Db, opts: { today: string; timeZone: string; now: Date }): Promise<Sweep> {
  const from = addDays(opts.today, -6);
  const [counts] = await db.query<{ captures: number; days: number; filed: number; done: number }>(
    `select
       (select count(*)::int from captures where undone_at is null and (captured_at at time zone $3)::date between $1::date and $2::date) as captures,
       (select count(distinct (captured_at at time zone $3)::date)::int from captures
          where undone_at is null and (captured_at at time zone $3)::date between $1::date and $2::date) as days,
       (select count(*)::int from items where deleted_at is null and parent_id is null
          and (created_at at time zone $3)::date between $1::date and $2::date) as filed,
       (select count(*)::int from items where deleted_at is null and status = 'done'
          and (completed_at at time zone $3)::date between $1::date and $2::date) as done`,
    [from, opts.today, opts.timeZone],
  );
  const mind = await onMyMind(db, opts);
  const all = mind.groups.flatMap((g) => g.items);
  const newThisWeek = (i: Item) => i.created_at.slice(0, 10) >= from;
  const open = all.filter((i) => i.group === "overdue" || i.group === "no_way_back");
  const openIds = new Set(open.map((i) => i.id));
  const cameIn = all.filter((i) => newThisWeek(i) && !openIds.has(i.id) && i.group !== "today" && i.group !== "week");
  const coming = all.filter((i) => i.group === "today" || i.group === "week");
  const history = await sweepHistory(db, 8);
  return {
    today: opts.today,
    from,
    week: { captures: counts?.captures ?? 0, daysCaptured: counts?.days ?? 0, filed: counts?.filed ?? 0, done: counts?.done ?? 0 },
    // Slipped first, oldest first; then the undated ones, newest first (the freshest are easiest to place).
    open: [
      ...open.filter((i) => i.group === "overdue"),
      ...open.filter((i) => i.group === "no_way_back").sort((a, b) => b.created_at.localeCompare(a.created_at)),
    ].slice(0, MAX),
    cameIn: cameIn.slice(0, MAX),
    coming: coming.slice(0, MAX),
    done: history.find((h) => h.week >= from) ?? null,
    history,
  };
}

export async function sweepHistory(db: Db, limit: number): Promise<SweepRecord[]> {
  const rows = await db.query<{ value: SweepRecord }>(
    `select value from app_meta where key like 'sweep:%' order by key desc limit $1`,
    [limit],
  );
  return rows.map((r) => r.value);
}

/** Finish the sweep: how clear your mind feels (1 to 5) and an optional line. Doing it again the same day replaces it. */
export async function closeSweep(db: Db, today: string, b: { mindClear: number; note?: string | null }): Promise<SweepRecord> {
  const rec: SweepRecord = { week: today, mindClear: b.mindClear, note: b.note?.trim() || null, at: new Date().toISOString() };
  await db.query(
    `insert into app_meta (key, value) values ($1, $2::jsonb)
     on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`,
    [`sweep:${today}`, JSON.stringify(rec)],
  );
  return rec;
}
