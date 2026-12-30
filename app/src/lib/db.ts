import * as SQLite from "expo-sqlite";
import type { Card, Item } from "./types";
import { mergeText, type TextOp } from "./autosave";
import { waitingToSend } from "./logic";

/**
 * The phone's own copy: chat history, the offline outbox, a cache of items for the Lists tab,
 * and the last Today/Week payloads so the app opens instantly and works on a plane.
 */
let db: SQLite.SQLiteDatabase | null = null;

export function local(): SQLite.SQLiteDatabase {
  if (!db) {
    db = SQLite.openDatabaseSync("lifeos.db");
    db.execSync(`
      pragma journal_mode = wal;
      create table if not exists outbox (
        id text primary key, op text not null, payload text not null, created_at text not null,
        attempts integer not null default 0, next_at integer not null default 0, last_error text
      );
      create table if not exists chat (
        id text primary key, role text not null, kind text not null, text text, transcript text,
        image_uris text, audio_uri text, cards text, reply text, capture_id text,
        state text not null default 'sent', undone integer not null default 0, created_at text not null
      );
      create index if not exists chat_time on chat (created_at);
      create table if not exists items (id text primary key, list text, status text, json text not null, updated_at text not null);
      create index if not exists items_list on items (list);
      create table if not exists kv (key text primary key, value text not null);
      create table if not exists journal (
        client_id text primary key, id text, state text not null, created_at text not null, json text not null
      );
      create index if not exists journal_time on journal (created_at);
    `);
    // Chat revamp (Dec 2026): versions of a turn (edit, retry), thumbs, edited mark. Added to older installs.
    for (const col of ["hidden integer not null default 0", "replaces text", "feedback text", "edited integer not null default 0"]) {
      try { db.execSync(`alter table chat add column ${col}`); } catch { /* already there */ }
    }
  }
  return db;
}

// ---------- key/value cache ----------
export function getKv<T>(key: string): T | null {
  const row = local().getFirstSync<{ value: string }>("select value from kv where key = ?", [key]);
  return row ? (JSON.parse(row.value) as T) : null;
}
export function setKv(key: string, value: unknown) {
  local().runSync("insert or replace into kv (key, value) values (?, ?)", [key, JSON.stringify(value)]);
}

// ---------- items cache ----------
export function cacheItems(items: Item[]) {
  const d = local();
  d.withTransactionSync(() => {
    for (const i of items) {
      if (i.deleted_at) d.runSync("delete from items where id = ?", [i.id]);
      else d.runSync("insert or replace into items (id, list, status, json, updated_at) values (?,?,?,?,?)",
        [i.id, i.list, i.status, JSON.stringify(i), i.updated_at]);
    }
  });
}
export function cachedItems(list?: string): Item[] {
  const rows = list
    ? local().getAllSync<{ json: string }>("select json from items where list = ? order by updated_at desc", [list])
    : local().getAllSync<{ json: string }>("select json from items order by updated_at desc");
  return rows.map((r) => JSON.parse(r.json) as Item);
}
export function cachedItem(id: string): Item | null {
  const r = local().getFirstSync<{ json: string }>("select json from items where id = ?", [id]);
  return r ? (JSON.parse(r.json) as Item) : null;
}
export function patchCachedItem(item: Item) { cacheItems([item]); }
export function removeCachedItem(id: string) { local().runSync("delete from items where id = ?", [id]); }

// ---------- chat ----------
export interface ChatRow {
  id: string; role: "me" | "magnus"; kind: string; text: string | null; transcript: string | null;
  imageUris: string[]; audioUri: string | null; cards: Card[]; reply: string | null; captureId: string | null;
  /** stopped: the person tapped stop while Magnus was answering. */
  state: "queued" | "sending" | "sent" | "failed" | "stopped"; undone: boolean; createdAt: string;
  /** An earlier version of a turn that was edited or retried. Shown only through the ‹ 1/2 › switcher. */
  hidden: boolean;
  /** The row this one replaced (edit or retry), so versions can be walked. */
  replaces: string | null;
  feedback: "up" | "down" | null;
  edited: boolean;
}
type ChatDb = { id: string; role: string; kind: string; text: string | null; transcript: string | null; image_uris: string | null;
  audio_uri: string | null; cards: string | null; reply: string | null; capture_id: string | null; state: string; undone: number; created_at: string;
  hidden: number | null; replaces: string | null; feedback: string | null; edited: number | null };

const toChat = (r: ChatDb): ChatRow => ({
  id: r.id, role: r.role as ChatRow["role"], kind: r.kind, text: r.text, transcript: r.transcript,
  imageUris: r.image_uris ? JSON.parse(r.image_uris) : [], audioUri: r.audio_uri, cards: r.cards ? JSON.parse(r.cards) : [],
  reply: r.reply, captureId: r.capture_id, state: r.state as ChatRow["state"], undone: !!r.undone, createdAt: r.created_at,
  hidden: !!r.hidden, replaces: r.replaces ?? null, feedback: (r.feedback as ChatRow["feedback"]) ?? null, edited: !!r.edited,
});

export function chatRows(limit = 200): ChatRow[] {
  return local().getAllSync<ChatDb>("select * from (select * from chat order by created_at desc limit ?) order by created_at asc", [limit]).map(toChat);
}
export function chatRow(id: string): ChatRow | null {
  const r = local().getFirstSync<ChatDb>("select * from chat where id = ?", [id]);
  return r ? toChat(r) : null;
}
/** The oldest message on the phone, for loading earlier history from the server. */
export function oldestChatAt(): string | null {
  return local().getFirstSync<{ at: string | null }>("select min(created_at) as at from chat")?.at ?? null;
}
export function putChat(row: Partial<ChatRow> & { id: string; role: ChatRow["role"]; kind: string; createdAt: string }) {
  local().runSync(
    `insert into chat (id, role, kind, text, transcript, image_uris, audio_uri, cards, reply, capture_id, state, undone, created_at, replaces, feedback, edited)
     values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     on conflict (id) do update set text = coalesce(excluded.text, chat.text), transcript = coalesce(excluded.transcript, chat.transcript),
       cards = coalesce(excluded.cards, chat.cards), reply = coalesce(excluded.reply, chat.reply),
       capture_id = coalesce(excluded.capture_id, chat.capture_id), state = excluded.state, undone = max(excluded.undone, chat.undone),
       feedback = coalesce(excluded.feedback, chat.feedback)`,
    [row.id, row.role, row.kind, row.text ?? null, row.transcript ?? null, row.imageUris?.length ? JSON.stringify(row.imageUris) : null,
     row.audioUri ?? null, row.cards ? JSON.stringify(row.cards) : null, row.reply ?? null, row.captureId ?? null,
     row.state ?? "sent", row.undone ? 1 : 0, row.createdAt, row.replaces ?? null, row.feedback ?? null, row.edited ? 1 : 0],
  );
}
export function updateChat(id: string, patch: Partial<Pick<ChatRow, "state" | "cards" | "reply" | "transcript" | "captureId" | "undone" | "hidden" | "feedback">>) {
  const sets: string[] = []; const vals: (string | number | null)[] = [];
  if (patch.state) { sets.push("state = ?"); vals.push(patch.state); }
  if (patch.cards) { sets.push("cards = ?"); vals.push(JSON.stringify(patch.cards)); }
  if (patch.reply !== undefined) { sets.push("reply = ?"); vals.push(patch.reply); }
  if (patch.transcript !== undefined) { sets.push("transcript = ?"); vals.push(patch.transcript); }
  if (patch.captureId !== undefined) { sets.push("capture_id = ?"); vals.push(patch.captureId); }
  if (patch.undone !== undefined) { sets.push("undone = ?"); vals.push(patch.undone ? 1 : 0); }
  if (patch.hidden !== undefined) { sets.push("hidden = ?"); vals.push(patch.hidden ? 1 : 0); }
  if (patch.feedback !== undefined) { sets.push("feedback = ?"); vals.push(patch.feedback); }
  if (!sets.length) return;
  local().runSync(`update chat set ${sets.join(", ")} where id = ?`, [...vals, id]);
}

// ---------- outbox ----------
export interface OutboxRow { id: string; op: string; payload: string; created_at: string; attempts: number; next_at: number; last_error: string | null }
export function enqueue(id: string, op: string, payload: unknown) {
  local().runSync("insert or ignore into outbox (id, op, payload, created_at) values (?,?,?,?)", [id, op, JSON.stringify(payload), new Date().toISOString()]);
}
export function dueOutbox(now = Date.now()): OutboxRow[] {
  return local().getAllSync<OutboxRow>("select * from outbox where next_at <= ? order by created_at, rowid", [now]);
}
/** What is on its way to the server right now (kept by sync.ts). */
export const sendingNow = new Set<string>();
/** Things whose send failed, and what's behind them: the "waiting to send" strip, Settings and the widget. */
export function outboxWaiting(): number {
  return waitingToSend(local().getAllSync<{ id: string; attempts: number }>("select id, attempts from outbox"), sendingNow);
}
/** Everything not confirmed by the server yet, being sent or not: what signing out would lose. */
export function outboxCount(): number {
  return local().getFirstSync<{ n: number }>("select count(*) as n from outbox")?.n ?? 0;
}
export function inOutbox(id: string): boolean {
  return !!local().getFirstSync("select 1 as n from outbox where id = ?", [id]);
}
/** Photos added to items and not on the server yet, oldest first. */
export function waitingPhotos(): { id: string; itemId: string; uri: string }[] {
  return local().getAllSync<{ id: string; payload: string }>("select id, payload from outbox where op = 'itemPhoto' order by created_at, rowid")
    .map((r) => ({ id: r.id, ...(JSON.parse(r.payload) as { itemId: string; uri: string }) }));
}
/** Words saved by themselves and not on the server yet, oldest first. */
export function waitingText(): { id: string; op: TextOp }[] {
  return local().getAllSync<{ id: string; payload: string }>("select id, payload from outbox where op = 'text' order by created_at, rowid")
    .map((r) => ({ id: r.id, op: JSON.parse(r.payload) as TextOp }));
}
/** Put these words in the queue in place of older ones for the same thing, all or nothing. */
export function enqueueText(id: string, next: TextOp) {
  local().withTransactionSync(() => {
    const older = waitingText().filter((w) => w.op.key === next.key);
    for (const w of older) outboxDone(w.id);
    enqueue(id, "text", mergeText(older.map((w) => w.op), next));
  });
}
export function outboxDone(id: string) { local().runSync("delete from outbox where id = ?", [id]); }
export function outboxFailed(id: string, attempts: number, nextAt: number, error: string) {
  local().runSync("update outbox set attempts = ?, next_at = ?, last_error = ? where id = ?", [attempts, nextAt, error, id]);
}
export function outboxRetryNow() { local().runSync("update outbox set next_at = 0"); }
/** When the next queued item is due, so the app can wake itself to send it. */
export function nextOutboxAt(): number | null {
  return local().getFirstSync<{ at: number | null }>("select min(next_at) as at from outbox")?.at ?? null;
}
/** Why the oldest waiting item hasn't gone, for the "waiting to send" strip. */
export function outboxLastError(): string | null {
  return local().getFirstSync<{ e: string | null }>("select last_error as e from outbox where last_error is not null order by created_at limit 1")?.e ?? null;
}

export function wipeLocal() {
  local().execSync("delete from outbox; delete from chat; delete from items; delete from kv; delete from journal;");
}
