import type { Db } from "../db/db.js";
import type { Pillar } from "./types.js";

export interface Goal {
  id: string; pillar: Pillar; title: string; why: string | null; measure: string | null;
  target: number | null; current: number | null; unit: string | null; due_date: string | null;
  status: "focus" | "waiting" | "done" | "dropped"; source: string; created_at: string; updated_at: string;
}

export interface Season {
  id: string; north_star: string | null; pillar_order: Pillar[];
  non_negotiables: { title: string; when: string; pillar?: Pillar }[];
  joy_picks: string[];
  day: { wake: string; workStart: string; workEnd: string; brief: string; shutdown: string };
  set_on: string; review_on: string; created_at: string;
}

export async function currentSeason(db: Db): Promise<Season | null> {
  const [s] = await db.query<Season>(`select * from seasons order by created_at desc limit 1`);
  return s ?? null;
}

export async function saveSeason(db: Db, s: Partial<Omit<Season, "id" | "created_at">>): Promise<Season> {
  const prev = await currentSeason(db);
  const merged = { ...prev, ...s };
  const [row] = await db.query<Season>(
    `insert into seasons (north_star, pillar_order, non_negotiables, joy_picks, day, set_on, review_on)
     values ($1, coalesce($2, array['wealth','health','wisdom','joy']), coalesce($3::jsonb, '[]'::jsonb),
       coalesce($4, array[]::text[]), coalesce($5::jsonb, '{"wake":"06:30","workStart":"10:00","workEnd":"19:00","brief":"07:30","shutdown":"21:30"}'::jsonb),
       coalesce($6::date, current_date), coalesce($7::date, current_date + 91))
     returning *`,
    [
      merged.north_star ?? null, merged.pillar_order ?? null,
      merged.non_negotiables ? JSON.stringify(merged.non_negotiables) : null,
      merged.joy_picks ?? null, merged.day ? JSON.stringify(merged.day) : null,
      s.set_on ?? null, s.review_on ?? null,
    ],
  );
  return row;
}

export async function listGoals(db: Db): Promise<Goal[]> {
  return db.query<Goal>(`select * from goals where status in ('focus','waiting') order by pillar, status, created_at`);
}

export async function upsertGoal(db: Db, g: Partial<Goal> & { pillar: Pillar; title: string }): Promise<Goal> {
  if (g.id) {
    const [row] = await db.query<Goal>(
      `update goals set pillar=$2, title=$3, why=$4, measure=$5, target=$6, current=$7, unit=$8, due_date=$9, updated_at=now()
       where id=$1 returning *`,
      [g.id, g.pillar, g.title, g.why ?? null, g.measure ?? null, g.target ?? null, g.current ?? null, g.unit ?? null, g.due_date ?? null],
    );
    return row;
  }
  const [row] = await db.query<Goal>(
    `insert into goals (pillar, title, why, measure, target, current, unit, due_date, status, source)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'waiting',coalesce($9,'app')) returning *`,
    [g.pillar, g.title, g.why ?? null, g.measure ?? null, g.target ?? null, g.current ?? null, g.unit ?? null, g.due_date ?? null, g.source ?? null],
  );
  return row;
}

/** One focus per pillar: making a goal the focus moves the current one back to waiting. */
export async function setFocus(db: Db, goalId: string): Promise<Goal> {
  return db.transaction(async (tx) => {
    const [goal] = await tx.query<Goal>(`select * from goals where id = $1`, [goalId]);
    if (!goal) throw new Error("Goal not found");
    await tx.query(`update goals set status = 'waiting', updated_at = now() where pillar = $1 and status = 'focus'`, [goal.pillar]);
    const [row] = await tx.query<Goal>(`update goals set status = 'focus', updated_at = now() where id = $1 returning *`, [goalId]);
    return row;
  });
}

export async function closeGoal(db: Db, goalId: string, status: "done" | "dropped", reason?: string): Promise<Goal> {
  return db.transaction(async (tx) => {
    const [row] = await tx.query<Goal>(`update goals set status = $2, updated_at = now() where id = $1 returning *`, [goalId, status]);
    if (status === "dropped") {
      // A dropped goal is a decision worth keeping, with its reason, for the weekly review.
      await tx.query(
        `insert into items (type, title, notes, pillar, source, goal_id) values ('decision', $1, $2, $3, 'app', $4)`,
        [`Dropped goal: ${row.title}`, reason ?? null, row.pillar, row.id],
      );
    }
    return row;
  });
}

/** 0 when on pace, up to 1 when far behind, from target, current and due date. */
export function goalGap(g: Goal, today: string): number {
  if (g.target == null || g.current == null || !g.due_date) return 0;
  const start = g.created_at.slice(0, 10);
  const total = Date.parse(g.due_date) - Date.parse(start);
  if (total <= 0) return g.current >= g.target ? 0 : 1;
  const elapsed = Math.min(1, Math.max(0, (Date.parse(today) - Date.parse(start)) / total));
  const expected = elapsed * g.target;
  if (expected <= 0) return 0;
  return Math.max(0, Math.min(1, (expected - g.current) / expected));
}
