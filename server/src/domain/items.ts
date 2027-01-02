import { doneRecurring, pastDayDone, reopenRecurring, stopRepeat } from "./comebacks.js";
import type { Db } from "../db/db.js";
import { nextStatus, type StatusAction } from "./status.js";
import type { Fit, Item, ItemType, ListName, Pillar, Progress, Source } from "./types.js";

export interface NewItem {
  type: ItemType;
  title: string;
  list?: ListName | null;
  originalText?: string | null;
  notes?: string | null;
  pillar?: Pillar | null;
  dueDate?: string | null;
  remindAt?: string | null;
  eventStart?: string | null;
  eventEnd?: string | null;
  person?: string | null;
  place?: string | null;
  source?: Source;
  sourceDetail?: string | null;
  url?: string | null;
  coverUrl?: string | null;
  fit?: Fit | null;
  progress?: Progress | null;
  groupId?: string | null;
  parentId?: string | null;
  goalId?: string | null;
  someday?: boolean;
  status?: "active" | "doing" | "done";
  rating?: "loved" | "fine" | "not_for_me" | null;
  captureId?: string | null;
  createdAt?: string | null;
}

const json = (v: unknown) => (v == null ? null : JSON.stringify(v));

export async function createItem(db: Db, n: NewItem): Promise<Item> {
  const [row] = await db.query<Item>(
    `insert into items (type, title, list, original_text, notes, pillar, due_date, remind_at, event_start, event_end,
       person, place, source, source_detail, url, cover_url, fit, progress, group_id, parent_id, goal_id, someday,
       status, rating, capture_id, completed_at, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19,$20,$21,$22,$23,$24,$25,
       case when $23 = 'done' then coalesce($26::timestamptz, now()) end, coalesce($26::timestamptz, now()))
     returning *`,
    [
      n.type, n.title.trim(), n.list ?? null, n.originalText ?? null, n.notes ?? null, n.pillar ?? null,
      n.dueDate ?? null, n.remindAt ?? null, n.eventStart ?? null, n.eventEnd ?? null, n.person ?? null,
      n.place ?? null, n.source ?? "text", n.sourceDetail ?? null, n.url ?? null, n.coverUrl ?? null,
      json(n.fit), json(n.progress), n.groupId ?? null, n.parentId ?? null, n.goalId ?? null, n.someday ?? false,
      n.status ?? "active", n.rating ?? null, n.captureId ?? null, n.createdAt ?? null,
    ],
  );
  return row;
}

export async function getItem(db: Db, id: string): Promise<Item | null> {
  const [row] = await db.query<Item>(`select * from items where id = $1 and deleted_at is null`, [id]);
  return row ?? null;
}

export interface ItemFilter {
  list?: ListName;
  type?: ItemType;
  status?: string[];
  someday?: boolean;
  updatedSince?: string;
  limit?: number;
}

export async function listItems(db: Db, f: ItemFilter = {}): Promise<Item[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace("?", `$${params.length}`)); };
  if (f.updatedSince) add("updated_at > ?", f.updatedSince);
  else where.push("deleted_at is null");
  if (f.list) add("list = ?", f.list);
  if (f.type) add("type = ?", f.type);
  if (f.status?.length) add("status = any(?)", f.status);
  if (f.someday != null) add("someday = ?", f.someday);
  params.push(f.limit ?? 500);
  return db.query<Item>(
    `select * from items ${where.length ? `where ${where.join(" and ")}` : ""}
     order by updated_at desc limit $${params.length}`,
    params,
  );
}

/** Fields a person can edit directly from the item screen or an action card. */
export interface ItemPatch {
  title?: string;
  notes?: string | null;
  pillar?: Pillar | null;
  list?: ListName | null;
  type?: ItemType;
  dueDate?: string | null;
  remindAt?: string | null;
  eventStart?: string | null;
  eventEnd?: string | null;
  person?: string | null;
  place?: string | null;
  fit?: Fit | null;
  progress?: Progress | null;
  someday?: boolean;
  goalId?: string | null;
  placeId?: string | null;
}

const PATCH_COLUMNS: Record<keyof ItemPatch, string> = {
  title: "title", notes: "notes", pillar: "pillar", list: "list", type: "type", dueDate: "due_date",
  remindAt: "remind_at", eventStart: "event_start", eventEnd: "event_end", person: "person", place: "place",
  fit: "fit", progress: "progress", someday: "someday", goalId: "goal_id", placeId: "place_id",
};

export async function updateItem(db: Db, id: string, patch: ItemPatch, known?: Item | null): Promise<Item | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, col] of Object.entries(PATCH_COLUMNS) as [keyof ItemPatch, string][]) {
    if (!(key in patch)) continue;
    const v = patch[key];
    params.push(col === "fit" || col === "progress" ? json(v) : v);
    sets.push(`${col} = $${params.length}${col === "fit" || col === "progress" ? "::jsonb" : ""}`);
  }
  if (!sets.length) return known ?? getItem(db, id);
  const before = known ?? await getItem(db, id);
  if (!before) return null;
  // Moving the date counts towards "moved 3 times, drop it?" in the shutdown.
  if ("dueDate" in patch && before.due_date && patch.dueDate !== before.due_date) {
    sets.push("moved_count = moved_count + 1");
  }
  params.push(id);
  const [row] = await db.query<Item>(
    `update items set ${sets.join(", ")}, updated_at = now() where id = $${params.length} returning *`,
    params,
  );
  return row ?? null;
}

export async function changeStatus(db: Db, id: string, change: StatusAction): Promise<Item> {
  // A repeating item is done for this time only: it comes back at its next time. Dropping it stops the repeat.
  if (change.action === "done") {
    const next = await doneRecurring(db, id, new Date(), change.day);
    if (next) return next;
  }
  if (change.action === "reopen") {
    const back = await reopenRecurring(db, id, new Date(), change.day);
    if (back) return back;
  }
  if (change.action === "drop") await stopRepeat(db, id);
  const item = await getItem(db, id);
  if (!item) throw new Error("Item not found");
  const status = nextStatus(item.status, change, !!item.progress);
  const doneAt = change.action === "done" ? await pastDayDone(db, change.day) : null;
  const [row] = await db.query<Item>(
    `update items set status = $2,
       completed_at = case when $2 = 'done' then coalesce($8::timestamptz, now()) when $2 in ('active','doing') then null else completed_at end,
       rating = coalesce($3, case when $2 = 'active' then null else rating end),
       done_note = case when $2 = 'done' then coalesce($4, done_note) when $2 = 'dropped' then coalesce($4, done_note) else done_note end,
       pause_reason = case when $2 = 'paused' then $5 else null end,
       pause_note = case when $2 = 'paused' then $6 else null end,
       resume_trigger = case when $2 = 'paused' then $7::jsonb else null end,
       paused_at = case when $2 = 'paused' then now() else null end,
       updated_at = now()
     where id = $1 returning *`,
    [
      id, status,
      change.action === "done" ? change.rating ?? null : null,
      change.action === "done" || change.action === "drop" ? change.note ?? null : null,
      change.action === "pause" ? change.reason : null,
      change.action === "pause" ? change.note ?? null : null,
      change.action === "pause" ? json(change.resume ?? null) : null, doneAt,
    ],
  );
  return row;
}

/** Log progress on a long thing ("read 20 pages") without finishing it. */
export async function logProgress(db: Db, id: string, delta: { add?: number; set?: number; stage?: string }): Promise<Item> {
  const item = await getItem(db, id);
  if (!item) throw new Error("Item not found");
  const p: Progress = { ...(item.progress ?? {}) };
  if (delta.set != null) p.current = delta.set;
  else if (delta.add != null) p.current = (p.current ?? 0) + delta.add;
  if (delta.stage) p.stage = delta.stage;
  const finished = p.total != null && p.current != null && p.current >= p.total;
  const status = finished ? "done" : item.status === "active" ? "doing" : item.status;
  const [row] = await db.query<Item>(
    `update items set progress = $2::jsonb, status = $3,
       completed_at = case when $3 = 'done' then now() else completed_at end, updated_at = now()
     where id = $1 returning *`,
    [id, JSON.stringify(p), status],
  );
  return row;
}

/** Soft delete; Undo of a capture uses this, and restore brings it back. */
export async function softDelete(db: Db, id: string): Promise<void> {
  await db.query(`update items set deleted_at = now(), updated_at = now() where id = $1`, [id]);
}

export async function restore(db: Db, id: string): Promise<void> {
  await db.query(`update items set deleted_at = null, updated_at = now() where id = $1`, [id]);
}

const normalise = (s: string) =>
  s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** An open item with the same kind (or on the same list) and nearly the same title, so a capture doesn't save twice. */
export async function findDuplicate(
  db: Db, n: { type: ItemType; list?: ListName | null; title: string },
): Promise<Item | null> {
  const rows = n.list
    ? await db.query<Item>(
        `select * from items where deleted_at is null and status in ('active','doing','paused') and list = $1
         order by created_at desc limit 1000`,
        [n.list],
      )
    : await db.query<Item>(
        `select * from items where deleted_at is null and status in ('active','doing','paused')
           and type = $1 and list is null order by created_at desc limit 1000`,
        [n.type],
      );
  const want = matchKey(n.title);
  return rows.find((r) => matchKey(r.title) === want)
    ?? rows.find((r) => closeEnough(matchKey(r.title), want))
    ?? null;
}

/** Title as compared: case, punctuation and a leading "the"/"a" don't matter. */
const matchKey = (s: string) => normalise(s).replace(/^(the|a|an)\s+/, "");

/** One typo in a short title, two in a long one ("Oppenhiemer", "Panchayt"). Very short titles must match exactly. */
function closeEnough(a: string, b: string): boolean {
  const n = Math.min(a.length, b.length);
  if (n < 5 || Math.abs(a.length - b.length) > 2) return false;
  return editDistance(a, b, n >= 10 ? 2 : 1) <= (n >= 10 ? 2 : 1);
}

function editDistance(a: string, b: string, max: number): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]!);
    }
    if (best > max) return best;
    prev = cur;
  }
  return prev[b.length]!;
}
