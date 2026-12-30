import type { Db } from "../db/db.js";
import type { HealthSummary } from "./health.js";
import { changeStatus, createItem, getItem, logProgress } from "./items.js";
import { findList } from "./lists.js";
import { must, pathsReady, pathView, PathError, resultsReady, syncPaths, tickPath, WRITING, type Ctx, type GoalLog, type PathView } from "./path.js";
import { stateOf, type Track } from "./pathPlan.js";
import { addDays, localDate } from "./time.js";
import type { Item } from "./types.js";

/**
 * What a goal's steps lead to. Two things can be kept:
 *   a log     what they did or measured: a line of a poem, 3 rounds, 78.5 kg, 20 pages of a book
 *   a result  a finished thing, which is an ordinary item on its list, so it opens and edits like any other
 * Milestones move from these by themselves (path.ts, moveByNumbers). Their words are kept exactly as given.
 */

export interface LogInput {
  /** The same log sent twice (a phone that was offline) counts once. */
  key: string;
  note?: string | null; amount?: number | null; trackId?: string | null;
  /** The book it was pages of; for a poem, the one being written (left out: the draft they're on, or a new one). */
  itemId?: string | null;
  day?: string | null; tick?: "step" | "small" | null; had?: number; source?: GoalLog["source"];
}

const words = (s: string | null | undefined) => s?.replace(/\r\n/g, "\n").trim() || null;
const ready = async (db: Db) => { if (!(await resultsReady(db))) throw new PathError("Logs aren't set up on the server yet. Run goal_results.sql first."); };
/** Up to a week back, never ahead, never before they locked it in. */
const dayOf = (day: string | null | undefined, today: string, lockedOn: string) => (day && day < today && day >= addDays(today, -7) && day >= lockedOn ? day : today);
const byKey = async (db: Db, key: string) => (await db.query<GoalLog & { deleted_at: string | null }>(`select *, day::text from goal_log where client_key = $1`, [key]))[0] ?? null;

/** First line of a poem, short enough to be its name until they give it one. */
export const nameOf = (text: string) => {
  const first = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "Untitled";
  return first.length > 60 ? `${first.slice(0, 57).trimEnd()}...` : first;
};
const joined = (a: string | null, b: string) => (a?.trim() ? `${a.replace(/\s+$/, "")}\n${b}` : b);
/** Takes the last place these words stand as whole lines out again. Edited since: left alone. */
export function without(text: string | null, line: string): string | null {
  if (!text) return text;
  const all = text.split("\n"), cut = line.split("\n");
  for (let i = all.length - cut.length; i >= 0; i--) if (cut.every((c, j) => all[i + j] === c)) return [...all.slice(0, i), ...all.slice(i + cut.length)].join("\n").trim() || null;
  return text;
}

const listTrack = (tracks: Track[], id?: string | null) => tracks.find((t) => t.kind === "count" && t.id === id) ?? tracks.find((t) => t.kind === "count") ?? null;

export async function logGoal(db: Db, goalId: string, b: LogInput, ctx: Ctx): Promise<{ path: PathView; logId: string | null; ticked: boolean }> {
  await ready(db);
  const { p, log, facts, today } = await must(db, goalId, ctx);
  const seen = await byKey(db, b.key);
  if (seen) return { path: (await pathView(db, goalId, ctx))!, logId: seen.id, ticked: false };
  const day = dayOf(b.day, today, p.locked_on);
  const note = words(b.note);
  let track = p.tracks.find((t) => t.id === b.trackId) ?? null;
  let amount = b.amount ?? null;
  let itemId: string | null = null;

  // The tick first: it belongs to the milestone they were on, even when this log reaches it.
  let ticked = false;
  const had = b.had ?? log.filter((l) => l.day === day).length;
  if (b.tick && stateOf(p.milestones, log, facts.met) === "step") {
    await tickPath(db, goalId, b.tick === "small" && !p.small ? "step" : b.tick, ctx, { day, had });
    ticked = log.filter((l) => l.day === day).length <= had;
  }

  const list = listTrack(p.tracks, b.trackId);
  if (list && (!track || track.kind === "count")) {
    track = null;
    if (WRITING.has(list.list!)) {
      amount = null;
      if (note) itemId = (await addLine(db, p.goal, list, note, b.itemId ?? null)).id;
    } else if (b.itemId) {
      const item = await getItem(db, b.itemId);
      if (item && item.list === list.list) {
        itemId = item.id;
        if (!item.goal_id) await db.query(`update items set goal_id = $2 where id = $1`, [item.id, goalId]);
        if (amount && amount > 0) await logProgress(db, item.id, { add: amount });
        else if (item.status === "active") await changeStatus(db, item.id, { action: "start" });
      }
    }
    if (!itemId) amount = null;
  } else if (!track) {
    amount = null;
  }
  if (!note && amount == null && !itemId) return { path: (await pathView(db, goalId, ctx))!, logId: null, ticked };
  const [row] = await db.query<{ id: string }>(
    `insert into goal_log (goal_id, track_id, day, amount, note, item_id, source, client_key) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [goalId, track?.id ?? null, day, amount, note, itemId, b.source ?? "you", b.key]);
  return { path: (await pathView(db, goalId, ctx))!, logId: row!.id, ticked };
}

/** A line goes into the piece they're on; without one, it starts a new one on that list. */
async function addLine(db: Db, goal: { id: string; pillar: Item["pillar"] }, list: Track, line: string, itemId: string | null): Promise<Item> {
  const [draft] = await db.query<Item>(
    `select * from items where list = $1 and parent_id is null and deleted_at is null and status = 'doing' and goal_id = $2 and ($3::uuid is null or id = $3::uuid) order by updated_at desc limit 1`,
    [list.list, goal.id, itemId]);
  if (draft) return (await db.query<Item>(`update items set notes = $2, updated_at = now() where id = $1 returning *`, [draft.id, joined(draft.notes, line)]))[0]!;
  return createItem(db, { type: "list_item", list: list.list!, title: nameOf(line), originalText: line, notes: line, pillar: goal.pillar, goalId: goal.id, status: "doing", source: "app" });
}

const theLog = async (db: Db, goalId: string, id: string) => {
  const [l] = await db.query<GoalLog>(`select *, day::text from goal_log where id = $1 and goal_id = $2 and deleted_at is null`, [id, goalId]);
  if (!l) throw new PathError("That's already gone");
  return l;
};
const inWriting = async (db: Db, itemId: string | null) => {
  const item = itemId ? await getItem(db, itemId) : null;
  return item && item.list && WRITING.has(item.list) ? item : null;
};

export async function editLog(db: Db, goalId: string, id: string, b: { note?: string | null; amount?: number | null }, ctx: Ctx): Promise<PathView> {
  await ready(db);
  const l = await theLog(db, goalId, id);
  const note = b.note === undefined ? l.note : words(b.note);
  const amount = b.amount === undefined ? l.amount : b.amount;
  const piece = await inWriting(db, l.item_id);
  if (piece && l.note && note && note !== l.note && (piece.notes ?? "").includes(l.note)) {
    const at = piece.notes!.lastIndexOf(l.note);
    await db.query(`update items set notes = $2, updated_at = now() where id = $1`, [piece.id, piece.notes!.slice(0, at) + note + piece.notes!.slice(at + l.note.length)]);
  }
  if (!piece && l.item_id && (amount ?? 0) !== (l.amount ?? 0)) await moveBook(db, l.item_id, (amount ?? 0) - (l.amount ?? 0));
  await db.query(`update goal_log set note = $2, amount = $3 where id = $1`, [id, note, amount]);
  return (await pathView(db, goalId, ctx))!;
}

/** Pages up or down by hand-correcting a log: finished when it gets to the end, open again when it no longer is. */
async function moveBook(db: Db, itemId: string, by: number) {
  const item = await getItem(db, itemId);
  if (!item || !by) return;
  if (by > 0) { await logProgress(db, itemId, { add: by }); return; }
  const current = Math.max(0, (item.progress?.current ?? 0) + by);
  const reopen = item.status === "done" && item.progress?.total != null && (item.progress.current ?? 0) >= item.progress.total && current < item.progress.total;
  await db.query(`update items set progress = coalesce(progress, '{}'::jsonb) || $2::jsonb, status = $3, completed_at = case when $3 = 'done' then completed_at end, updated_at = now() where id = $1`,
    [itemId, JSON.stringify({ current }), reopen ? "doing" : item.status]);
}

/** Take a log back, with what it did: the line leaves the poem, the pages come off the book, a finished thing is open again. */
export async function removeLog(db: Db, goalId: string, id: string, ctx: Ctx): Promise<PathView> {
  await ready(db);
  const l = await theLog(db, goalId, id);
  await db.query(`update goal_log set deleted_at = now() where id = $1`, [id]);
  const piece = await inWriting(db, l.item_id);
  if (l.kind === "finish") {
    const item = l.item_id ? await getItem(db, l.item_id) : null;
    if (item?.status === "done") await db.query(`update items set status = 'doing', completed_at = null, updated_at = now() where id = $1`, [item.id]);
  } else if (piece && l.note) {
    const left = without(piece.notes, l.note);
    // The poem was only this line: it goes too. It comes back from the bin like any item.
    if (!left && piece.status === "doing") await db.query(`update items set deleted_at = now(), updated_at = now() where id = $1`, [piece.id]);
    else if (left !== piece.notes) await db.query(`update items set notes = $2, updated_at = now() where id = $1`, [piece.id, left]);
  } else if (l.item_id && l.amount) await moveBook(db, l.item_id, -l.amount);
  return (await pathView(db, goalId, ctx))!;
}

export interface ResultInput {
  key: string; /** Something already on the list; left out, a new one is made. */ itemId?: string | null;
  title?: string | null; text?: string | null; rating?: Item["rating"]; trackId?: string | null; day?: string | null;
  /** Finishing it was today's work too. */ tick?: boolean; had?: number;
}

/** It's finished: a poem with its words, or a book off the Read list. It's an item on that list from now on. */
export async function finishResult(db: Db, goalId: string, b: ResultInput, ctx: Ctx): Promise<{ path: PathView; item: Item; logId: string; ticked: boolean }> {
  await ready(db);
  const { p, log, facts, today } = await must(db, goalId, ctx);
  const seen = await byKey(db, b.key);
  if (seen?.item_id) return { path: (await pathView(db, goalId, ctx))!, item: (await getItem(db, seen.item_id))!, logId: seen.id, ticked: false };
  const track = listTrack(p.tracks, b.trackId);
  if (!track || !(await findList(db, track.list!))) throw new PathError("This goal isn't about finishing things on a list. Add a count to one of its milestones first.");
  const day = dayOf(b.day, today, p.locked_on);
  const text = b.text === undefined ? undefined : words(b.text);
  const title = b.title?.replace(/\s+/g, " ").trim() || null;
  let item = b.itemId ? await getItem(db, b.itemId) : null;
  if (b.itemId && !item) throw new PathError("That one was deleted");

  let ticked = false;
  if (b.tick && stateOf(p.milestones, log, facts.met) === "step") {
    const had = log.filter((l) => l.day === day).length;
    if (!had) { await tickPath(db, goalId, "step", ctx, { day, had: b.had ?? 0 }); ticked = true; }
  }
  if (!item) {
    if (!title && !text) throw new PathError("Give it a name first");
    item = await createItem(db, {
      type: "list_item", list: track.list!, title: title ?? nameOf(text!), originalText: text ?? title, notes: text ?? null, pillar: p.goal.pillar, goalId, status: "done", rating: b.rating ?? null, source: "app",
    });
  } else {
    await db.query(`update items set title = coalesce($2, title), notes = case when $3 then $4 else notes end, goal_id = $5, updated_at = now() where id = $1`,
      [item.id, title, text !== undefined, text ?? null, goalId]);
    if (item.status !== "done") {
      if (item.status === "paused" || item.status === "dropped") await db.query(`update items set status = 'active', pause_reason = null, paused_at = null where id = $1`, [item.id]);
      await changeStatus(db, item.id, { action: "done", rating: b.rating ?? undefined });
    }
    await count(db, goalId, p.tracks, item.id, true);
  }
  // Finished on Sunday, said on Monday.
  if (day !== today) await db.query(`update items set completed_at = ($2 || 'T12:00:00')::timestamp at time zone $3 where id = $1`, [item.id, day, ctx.tz]);
  const [row] = await db.query<{ id: string }>(
    `insert into goal_log (goal_id, kind, track_id, day, item_id, client_key) values ($1, 'finish', $2, $3, $4, $5) returning id`, [goalId, track.id, day, item.id, b.key]);
  return { path: (await pathView(db, goalId, ctx))!, item: (await getItem(db, item.id))!, logId: row!.id, ticked };
}

const count = (db: Db, goalId: string, tracks: Track[], itemId: string, on: boolean) => db.query(
  `update goal_paths set tracks = $2::jsonb, updated_at = now() where goal_id = $1`,
  [goalId, JSON.stringify(tracks.map((t) => (t.kind !== "count" ? t : { ...t, skip: [...t.skip.filter((x) => x !== itemId), ...(on ? [] : [itemId])] })))]);

/** "Don't count this one" and back. The item itself stays as it is. */
export async function countResult(db: Db, goalId: string, itemId: string, on: boolean, ctx: Ctx): Promise<PathView> {
  await ready(db);
  const { p } = await must(db, goalId, ctx);
  await count(db, goalId, p.tracks, itemId, on);
  await db.query(on ? `update items set goal_id = $2, updated_at = now() where id = $1` : `update items set goal_id = null, updated_at = now() where id = $1 and goal_id = $2`, [itemId, goalId]);
  return (await pathView(db, goalId, ctx))!;
}

/**
 * From the copy of Magnus Health's summary: weigh-ins become logs, and a workout ticks an exercise goal's step.
 * Read only, and each reading once: one they removed here doesn't come back.
 */
export async function logsFromHealth(db: Db, s: HealthSummary, ctx: Ctx): Promise<void> {
  if (!(await pathsReady(db)) || !(await resultsReady(db))) return;
  const rows = await db.query<{ goal_id: string; tracks: Track[]; by_workout: boolean; locked_on: string }>(
    `select goal_id, tracks, by_workout, locked_on::text from goal_paths where status = 'locked' and (by_workout or tracks::text like '%"weight"%')`);
  const today = localDate(ctx.now, ctx.tz);
  for (const p of rows) {
    const weight = p.tracks.find((t) => t.health === "weight");
    for (const w of weight ? s.body?.weights ?? [] : []) {
      if (!(w.weightKg > 0) || w.date < p.locked_on || w.date > today) continue;
      await db.query(
        `insert into goal_log (goal_id, track_id, day, amount, source, client_key) values ($1, $2, $3, $4, 'health', $5)
         on conflict (user_id, client_key) do update set amount = excluded.amount`,
        [p.goal_id, weight!.id, w.date, w.weightKg, `health:weight:${p.goal_id}:${w.date}`]);
    }
    for (const d of p.by_workout ? s.days ?? [] : []) {
      const did = [...(d.workouts ?? []).map((w) => ({ name: w.title, min: w.durationMin })), ...(d.activities ?? []).filter((a) => (a.durationMin ?? 0) >= 10).map((a) => ({ name: a.label, min: a.durationMin }))];
      if (!did.length || d.date < p.locked_on || d.date > today) continue;
      const [fresh] = await db.query(
        `insert into goal_log (goal_id, day, note, source, client_key) values ($1, $2, $3, 'health', $4) on conflict (user_id, client_key) do nothing returning id`,
        [p.goal_id, d.date, did.map((x) => `${x.name}${x.min ? `, ${Math.round(x.min)} min` : ""}`).join("; "), `health:workout:${p.goal_id}:${d.date}`]);
      if (fresh) await tickPath(db, p.goal_id, "step", ctx, { day: d.date, had: 0 }).catch((e) => { if (!(e instanceof PathError)) throw e; });
    }
    await syncPaths(db, ctx, p.goal_id);
  }
}
