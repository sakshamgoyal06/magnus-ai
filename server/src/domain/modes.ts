import type { Db } from "../db/db.js";
import { addDays, daysBetween } from "./time.js";
import type { ModeKind } from "./types.js";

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

/** Default length, and which items each mode holds back (pauses until it ends). */
export const MODE_RULES: Record<ModeKind, {
  label: string;
  defaultDays: number;
  maxDays: number;
  holdsBack: (item: { type: string; pillar: string | null; list: string | null; due_date: string | null }, endsOn: string) => boolean;
}> = {
  mvd: {
    label: "Minimum viable day", defaultDays: 1, maxDays: 1,
    holdsBack: () => false, // nothing is paused; Today just shows less
  },
  sick: {
    label: "Sick", defaultDays: 3, maxDays: 14,
    holdsBack: (i) => i.type === "todo" && (i.pillar === "health" || i.pillar === "wisdom"),
  },
  crunch: {
    label: "Crunch", defaultDays: 5, maxDays: 14,
    holdsBack: (i, endsOn) =>
      (i.type === "todo" && (i.pillar === "wisdom" || i.pillar === "joy") && (!i.due_date || i.due_date > endsOn)) ||
      i.type === "idea",
  },
  away: {
    label: "Away", defaultDays: 3, maxDays: 60,
    holdsBack: (i) => i.type === "shopping" || (i.type === "todo" && i.pillar === "health"),
  },
  low_mood: {
    label: "Low mood", defaultDays: 2, maxDays: 7,
    holdsBack: (i, endsOn) => i.type === "todo" && !!i.due_date && i.due_date > addDays(endsOn, 1),
  },
};

/** Minimum viable day can run at most 4 weeks in a row. */
export const MVD_STREAK_CAP = 28;

export async function activeMode(db: Db, today: string): Promise<Mode | null> {
  const [m] = await db.query<Mode>(
    `select * from modes where ended_at is null and starts_on <= $1 and ends_on >= $1 order by created_at desc limit 1`,
    [today],
  );
  return m ?? null;
}

export class ModeError extends Error {}

/**
 * Turn a mode on. Ends any current mode (one at a time), pauses what the new one holds back with
 * reason "mode" and a resume trigger on this mode ending. Returns the mode and the paused item ids.
 */
export async function startMode(
  db: Db, today: string, kind: ModeKind, opts: { endsOn?: string; place?: string; note?: string } = {},
): Promise<{ mode: Mode; pausedIds: string[]; replaced: Mode | null }> {
  const rule = MODE_RULES[kind];
  const endsOn = opts.endsOn ?? addDays(today, rule.defaultDays - 1);
  if (endsOn < today) throw new ModeError("A mode can't end before it starts.");
  if (daysBetween(today, endsOn) + 1 > rule.maxDays) {
    throw new ModeError(`${rule.label} can last at most ${rule.maxDays} days.`);
  }
  if (kind === "mvd") {
    const streak = await mvdStreak(db, today);
    if (streak >= MVD_STREAK_CAP) {
      throw new ModeError("Minimum viable day has run 4 weeks in a row. Time to rebalance goals instead.");
    }
  }
  return db.transaction(async (tx) => {
    const replaced = await activeMode(tx, today);
    if (replaced) await endMode(tx, replaced.id, today);
    const [mode] = await tx.query<Mode>(
      `insert into modes (kind, starts_on, ends_on, place, note) values ($1,$2,$3,$4,$5) returning *`,
      [kind, today, endsOn, opts.place ?? null, opts.note ?? null],
    );
    const open = await tx.query<{ id: string; type: string; pillar: string | null; list: string | null; due_date: string | null }>(
      `select id, type, pillar, list, due_date from items where deleted_at is null and status in ('active','doing')`,
    );
    const pausedIds = open.filter((i) => rule.holdsBack(i, endsOn)).map((i) => i.id);
    if (pausedIds.length) {
      await tx.query(
        `update items set status = 'paused', pause_reason = 'mode', paused_at = now(), updated_at = now(),
           pause_note = $2, resume_trigger = $3::jsonb
         where id = any($1)`,
        [pausedIds, `${rule.label} until ${endsOn}`, JSON.stringify({ kind: "mode_end", modeId: mode.id })],
      );
    }
    return { mode, pausedIds, replaced };
  });
}

/** End a mode (by hand or on expiry). Items it paused come back. */
export async function endMode(db: Db, modeId: string, today: string): Promise<{ resumedIds: string[] }> {
  await db.query(
    `update modes set ended_at = now(), ends_on = least(ends_on, $2::date) where id = $1 and ended_at is null`,
    [modeId, today],
  );
  const rows = await db.query<{ id: string }>(
    `update items set status = case when progress is null then 'active' else 'doing' end,
       pause_reason = null, pause_note = null, resume_trigger = null, paused_at = null, updated_at = now()
     where status = 'paused' and resume_trigger->>'kind' = 'mode_end' and resume_trigger->>'modeId' = $1
     returning id`,
    [modeId],
  );
  return { resumedIds: rows.map((r) => r.id) };
}

/** Modes whose end date has passed expire by themselves. */
export async function expireModes(db: Db, today: string): Promise<string[]> {
  const due = await db.query<Mode>(`select * from modes where ended_at is null and ends_on < $1`, [today]);
  const resumed: string[] = [];
  for (const m of due) resumed.push(...(await endMode(db, m.id, m.ends_on)).resumedIds);
  return resumed;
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
