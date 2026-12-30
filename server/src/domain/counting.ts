import { randomUUID } from "node:crypto";
import type { Did } from "../ai/journal.js";
import type { Db } from "../db/db.js";
import { advanceRecurring, recurringFor, zonedInstant } from "./comebacks.js";
import { closingDay, DAY_TURNS } from "./dayReview.js";
import { changeStatus, getItem, logProgress } from "./items.js";
import { logGoal, removeLog } from "./goalResults.js";
import { PathError, pathsReady, pathViews, resultsReady, syncPathOfItem } from "./path.js";
import { getRoutine, listRoutines } from "./routines.js";
import { addDays, localDate } from "./time.js";
import type { Pillar, Progress } from "./types.js";

/**
 * Counting what they wrote. "Gym kiya, 20 pages padhe" ticks the Gym routine and moves the book on, right
 * away, with an Undo under Magnus's answer.
 *
 * Code picks what could count (open routines, to-dos that matter that day, books on the go) and Claude only
 * points at those, with the words that say it was done. Anything it makes up, or can't quote, is dropped.
 */

export interface Countable { ref: string; kind: "routine" | "todo" | "progress" | "measure"; id: string; itemId: string | null; title: string; pillar: Pillar | null; unit: string | null; current: number | null; total: number | null; /** measure: the goal the number belongs to. */ goalId?: string }

/** One thing an entry counted, and what it takes to put it back. */
export interface Counted {
  id: string;
  kind: Countable["kind"];
  /** The item behind it, to open for editing. */
  itemId: string | null;
  title: string;
  pillar: Pillar | null;
  /** "20 pages" for progress. */
  line: string | null;
  undone?: boolean;
  was?: Was;
}
interface Was { day: string; routineId?: string; log?: string | null; remindAt?: string | null; dueDate?: string | null; completedAt?: string | null; nextAt?: string | null; after?: string | null; status?: string; amount?: number; goalId?: string; logId?: string }

interface Ctx { tz: string; now: Date }

const dayStart = (day: string, tz: string) => zonedInstant(day, DAY_TURNS, tz).toISOString();

/** What an entry about `day` could count. Things already ticked or moved that day are left out, so nothing counts twice. */
export async function countables(db: Db, day: string, ctx: Ctx, opts: { progress: boolean }): Promise<Countable[]> {
  const from = dayStart(day, ctx.tz), to = dayStart(addDays(day, 1), ctx.tz);
  const [routines, logged, todos, going, measures] = await Promise.all([
    listRoutines(db),
    db.query<{ routine_id: string }>(`select routine_id from routine_log where day = $1 and state = 'done'`, [day]),
    db.query<{ id: string; title: string; pillar: Pillar | null }>(
      `select i.id, i.title, i.pillar from items i left join goals g on g.id = i.goal_id
       where i.deleted_at is null and i.status in ('active', 'doing') and not i.someday and i.type in ('todo', 'reminder', 'follow_up')
         and i.created_at < $2
         and not exists (select 1 from comebacks c where c.item_id = i.id and c.kind = 'recurring' and c.status = 'active')
         and (g.status = 'focus' or coalesce(i.due_date, (i.remind_at at time zone $3)::date) <= $1::date)
       order by coalesce(i.due_date, (i.remind_at at time zone $3)::date) desc nulls last, i.created_at desc limit 20`, [day, to, ctx.tz],
    ),
    // Moved by hand today already: writing about it at night must not add it again.
    opts.progress ? db.query<{ id: string; title: string; pillar: Pillar | null; progress: Progress }>(
      `select id, title, pillar, progress from items where deleted_at is null and type = 'list_item' and status in ('active', 'doing')
         and progress ->> 'current' is not null and progress ->> 'unit' is not null and updated_at < $1 order by updated_at desc limit 8`, [from],
    ) : [],
    opts.progress ? goalMeasures(db, day, ctx) : [],
  ]);
  const done = new Set(logged.map((l) => l.routine_id));
  // A goal between steps ("Did you make it?") asks a question only they can answer.
  if (await pathsReady(db)) {
    for (const p of await db.query<{ routine_id: string }>(`select routine_id from goal_paths where status = 'locked' and offer is null and routine_id is not null`)) done.add(p.routine_id);
  }
  const none = { unit: null, current: null, total: null };
  return [
    ...routines.filter((r) => r.kind === "routine" && r.link !== "journal" && !done.has(r.id)).slice(0, 20)
      .map((r, i): Countable => ({ ref: `R${i + 1}`, kind: "routine", id: r.id, itemId: r.item_id, title: r.title, pillar: r.pillar, ...none })),
    ...todos.map((x, i): Countable => ({ ref: `T${i + 1}`, kind: "todo", id: x.id, itemId: x.id, title: x.title, pillar: x.pillar, ...none })),
    ...going.map((x, i): Countable => ({
      ref: `P${i + 1}`, kind: "progress", id: x.id, itemId: x.id, title: x.title, pillar: x.pillar, unit: x.progress.unit ?? null, current: x.progress.current ?? null, total: x.progress.total ?? null,
    })),
    ...measures.map((x, i): Countable => ({ ...x, ref: `M${i + 1}` })),
  ];
}

/** Numbers their goals move by ("rounds without stopping", "money saved"), unless one was logged that day already. */
async function goalMeasures(db: Db, day: string, ctx: Ctx): Promise<Omit<Countable, "ref">[]> {
  if (!(await resultsReady(db))) return [];
  return (await pathViews(db, ctx, { sync: false })).flatMap((v) => v.tracks
    .filter((t) => t.kind !== "count" && !t.health && !v.history.some((d) => d.day === day && d.logs.some((l) => l.track_id === t.id)))
    .map((t) => ({ kind: "measure" as const, id: t.id, goalId: v.goal.id, itemId: null, title: `${t.label}, for ${v.goal.title}`, pillar: v.goal.pillar, unit: t.unit, current: t.value, total: null }))).slice(0, 6);
}

const plain = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** Only what's on the list, said in words that are really in the entry, and once each. */
export function sure(did: Did[], list: Countable[], words: string): { c: Countable; amount: number | null }[] {
  const text = ` ${plain(words)} `;
  const seen = new Set<string>();
  const out: { c: Countable; amount: number | null }[] = [];
  for (const d of did) {
    const c = list.find((x) => x.ref === d.ref);
    const quote = plain(d.quote);
    if (!c || seen.has(c.ref) || !quote || !text.includes(` ${quote} `)) continue;
    let amount: number | null = null;
    if (c.kind === "progress") {
      amount = d.reached != null ? d.reached - (c.current ?? 0) : d.amount;
      if (amount == null || !Number.isFinite(amount) || amount <= 0 || (c.total != null && (c.current ?? 0) + amount > c.total)) continue;
    }
    if (c.kind === "measure") {
      amount = d.amount ?? d.reached;
      if (amount == null || !Number.isFinite(amount) || amount <= 0) continue;
    }
    seen.add(c.ref);
    out.push({ c, amount });
  }
  return out;
}

const iso = (v: string | null | undefined) => (v ? new Date(v).toISOString() : null);

/** Ticks a routine for the entry's day, which just after midnight, or read again later, is not today. */
async function tickRoutine(db: Db, c: Countable, day: string, ctx: Ctx): Promise<Was | null> {
  const r = await getRoutine(db, c.id);
  if (!r || r.status !== "active") return null;
  const [log] = await db.query<{ state: string }>(`select state from routine_log where routine_id = $1 and day = $2`, [r.id, day]);
  if (log?.state === "done") return null;
  const item = r.item_id ? await getItem(db, r.item_id) : null;
  const cb = r.item_id ? await recurringFor(db, r.item_id) : null;
  const was: Was = {
    day, routineId: r.id, log: log?.state ?? null, remindAt: iso(item?.remind_at), dueDate: item?.due_date ?? null, completedAt: iso(item?.completed_at), nextAt: iso(cb?.next_at),
  };
  await db.query(
    `insert into routine_log (routine_id, day, state) values ($1, $2, 'done') on conflict (routine_id, day) do update set state = excluded.state`, [r.id, day],
  );
  // The reminder moves on only when it was still waiting for that day.
  if (cb && item?.remind_at && localDate(new Date(item.remind_at), ctx.tz) <= day) was.after = iso((await advanceRecurring(db, cb, ctx.tz, ctx.now, true, day))?.remind_at);
  // A goal's daily step: the tick moves the goal on.
  if (r.item_id) await syncPathOfItem(db, r.item_id, ctx);
  return was;
}

export async function applyCounts(db: Db, picks: { c: Countable; amount: number | null }[], day: string, ctx: Ctx): Promise<Counted[]> {
  const out: Counted[] = [];
  for (const { c, amount } of picks) {
    let was: Was | null = null;
    let line: string | null = null;
    if (c.kind === "routine") was = await tickRoutine(db, c, day, ctx);
    else if (c.kind === "measure") {
      const r = await logGoal(db, c.goalId!, { key: `journal:${randomUUID()}`, trackId: c.id, amount, day, source: "journal" }, ctx).catch((e) => { if (e instanceof PathError) return null; throw e; });
      if (r?.logId) { was = { day, goalId: c.goalId, logId: r.logId }; line = `${amount} ${c.unit}`.trim(); }
    }
    else {
      const item = await getItem(db, c.id);
      if (!item || item.deleted_at || (item.status !== "active" && item.status !== "doing")) continue;
      was = { day, status: item.status, completedAt: iso(item.completed_at) };
      if (c.kind === "todo") await changeStatus(db, c.id, { action: "done" });
      else {
        was.amount = amount!;
        await logProgress(db, c.id, { add: amount! });
        line = `${amount} ${c.unit}`;
      }
    }
    if (was) out.push({ id: `${c.kind}-${c.goalId ? `${c.goalId}-` : ""}${c.id}`, kind: c.kind, itemId: c.itemId, title: c.title, pillar: c.pillar, line, was });
  }
  return out;
}

/** Puts one count back. What they changed by hand since is left alone. */
export async function takeBack(db: Db, x: Counted, ctx: Ctx): Promise<void> {
  const w = x.was;
  if (!w || x.undone) return;
  if (x.kind === "routine") {
    if (w.log) await db.query(`update routine_log set state = $3 where routine_id = $1 and day = $2`, [w.routineId, w.day, w.log]);
    else await db.query(`delete from routine_log where routine_id = $1 and day = $2`, [w.routineId, w.day]);
    // Still that day, and the reminder is where counting left it: back to when it was going to ring.
    if (x.itemId && w.after && w.day === closingDay(ctx.now, ctx.tz)) {
      const [moved] = await db.query<{ id: string }>(
        `update items set remind_at = $2, due_date = $3, completed_at = $4, updated_at = now() where id = $1 and remind_at = $5 returning id`,
        [x.itemId, w.remindAt, w.dueDate, w.completedAt, w.after],
      );
      if (moved) await db.query(
        `update comebacks set next_at = $2, fired_count = greatest(fired_count - 1, 0), acted_count = greatest(acted_count - 1, 0), updated_at = now()
         where item_id = $1 and kind = 'recurring' and status = 'active'`, [x.itemId, w.nextAt ?? w.remindAt],
      );
    } else if (x.itemId) await db.query(`update items set completed_at = null where id = $1 and status <> 'done' and (completed_at at time zone $2)::date in ($3::date, $3::date + 1)`, [x.itemId, ctx.tz, w.day]);
    if (x.itemId && (await pathsReady(db))) {
      if (!w.log) await db.query(`delete from path_log where day = $2 and source = 'tick' and goal_id in (select goal_id from goal_paths where routine_id = $1)`, [w.routineId, w.day]);
      await syncPathOfItem(db, x.itemId, ctx);
    }
    return;
  }
  if (x.kind === "measure") {
    if (w.goalId && w.logId) await removeLog(db, w.goalId, w.logId, ctx).catch((e) => { if (!(e instanceof PathError)) throw e; });
    return;
  }
  const item = await getItem(db, x.itemId!);
  if (!item) return;
  if (x.kind === "todo") {
    if (item.status === "done") await db.query(`update items set status = $2, completed_at = $3, updated_at = now() where id = $1`, [item.id, w.status, w.completedAt]);
    return;
  }
  const current = Math.max(0, (item.progress?.current ?? 0) - (w.amount ?? 0));
  await db.query(
    `update items set progress = progress || $2::jsonb, status = $3, completed_at = case when status = 'done' then $4 else completed_at end, updated_at = now() where id = $1`,
    [item.id, JSON.stringify({ current }), item.status === "done" || item.status === "doing" ? w.status : item.status, w.completedAt],
  );
}
