import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { api, ApiError, isLimited, isOffline, reportStatus, type CaptureUpload } from "./api";
import { emit } from "./bus";
import {
  cacheItems, dueOutbox, enqueue, getKv, outboxDone, outboxFailed, outboxRetryNow, putChat, setKv, updateChat,
} from "./db";
import { backoffMs } from "./logic";
import { cancelReminder, reconcileReminders, scheduleReminder } from "./notify";
import type { Card, Item } from "./types";

export const newId = () => Crypto.randomUUID();

const mediaDir = () => {
  const d = new Directory(Paths.document, "outbox");
  d.create({ idempotent: true, intermediates: true });
  return d;
};

/** Copy a recording or photo out of the cache into app storage so it survives until it's sent. */
function keep(uri: string, name: string): string {
  try {
    const dest = new File(mediaDir(), name);
    new File(uri).copySync(dest);
    return dest.uri;
  } catch {
    return uri;
  }
}
function drop(uri?: string | null) {
  if (!uri || !uri.includes("/outbox/")) return;
  try { new File(uri).delete(); } catch { /* already gone */ }
}

export interface NewCapture {
  kind: "text" | "voice" | "photo" | "share";
  text?: string | null; audioUri?: string | null; imageUris?: string[]; sharedUrl?: string | null; sharedApp?: string | null;
}

/** Send whatever is waiting now instead of at the next back-off step (the "Try now" button). */
export function sendQueuedNow() {
  outboxRetryNow();
  return flush();
}

/** Every capture goes through the outbox first, so nothing is lost offline. */
export async function capture(c: NewCapture): Promise<string> {
  const clientId = newId();
  const capturedAt = new Date().toISOString();
  const audioUri = c.audioUri ? keep(c.audioUri, `${clientId}.m4a`) : null;
  const imageUris = (c.imageUris ?? []).map((u, i) => keep(u, `${clientId}-${i}.jpg`));
  putChat({
    id: clientId, role: "me", kind: c.kind, text: c.text ?? c.sharedUrl ?? null, imageUris, audioUri,
    state: "sending", createdAt: capturedAt,
  });
  const upload: CaptureUpload = { clientId, kind: c.kind, text: c.text, sharedUrl: c.sharedUrl, sharedApp: c.sharedApp, capturedAt, audioUri, imageUris };
  enqueue(clientId, "capture", upload);
  emit("chat", "outbox");
  void flush();
  return clientId;
}

/** Status changes, progress, edits: try now, queue if offline. Returns the server's answer when online. */
export async function call<T>(op: { method: "POST" | "PATCH" | "DELETE" | "PUT"; path: string; json?: unknown }): Promise<T | null> {
  const id = newId();
  enqueue(id, "call", op);
  emit("outbox");
  const r = await runOne(id, "call", op);
  return (r as T) ?? null;
}

let flushing: Promise<void> | null = null;
export function flush(): Promise<void> {
  if (!flushing) flushing = doFlush().finally(() => { flushing = null; });
  return flushing;
}

async function doFlush() {
  for (const row of dueOutbox()) {
    const ok = await runOne(row.id, row.op, JSON.parse(row.payload), row.attempts);
    if (ok === OFFLINE) break; // no point hammering the rest while offline
  }
  emit("outbox");
}

const OFFLINE = Symbol("offline");

async function runOne(id: string, op: string, payload: any, attempts = 0): Promise<unknown> {
  try {
    if (op === "capture") {
      const res = await api.capture(payload as CaptureUpload);
      onCaptured(payload as CaptureUpload, res.captureId, res.transcript, res.reply, res.cards);
      outboxDone(id);
      return res;
    }
    if (op === "journal") {
      const { uploadJournal, onJournalSent } = await import("./journal");
      const res = await uploadJournal(payload);
      onJournalSent(payload, res);
      outboxDone(id);
      emit("journal");
      return res;
    }
    if (op === "call") {
      const res = await rawCall(payload);
      outboxDone(id);
      if (res && typeof res === "object" && "id" in (res as object) && "type" in (res as object)) {
        cacheItems([res as Item]);
        emit("items");
      }
      return res;
    }
    outboxDone(id);
    return null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (isOffline(e)) {
      const n = attempts + 1;
      outboxFailed(id, n, Date.now() + backoffMs(n), msg);
      // Keep the real reason on the bubble, so a photo that never leaves the phone says why.
      if (op === "capture") { updateChat(id, { state: "queued", reply: msg }); emit("chat"); }
      if (op === "journal") { (await import("./journal")).setLocalState(id, "queued"); emit("journal"); }
      return OFFLINE;
    }
    if (isLimited(e)) {
      // Today's limit is reached: keep it queued, show why, try again in an hour.
      outboxFailed(id, attempts + 1, Date.now() + 60 * 60_000, msg);
      if (op === "capture") { updateChat(id, { state: "queued", reply: msg }); emit("chat"); }
      if (op === "journal") { (await import("./journal")).setLocalState(id, "queued"); emit("journal"); }
      return OFFLINE;
    }
    if (e instanceof ApiError && e.status === 401) return OFFLINE; // signed out; the phone is wiped next.
    // The server refused it (bad request, gone). Don't retry forever; show it as failed.
    outboxDone(id);
    if (op === "capture") { updateChat(id, { state: "failed", reply: msg }); emit("chat"); }
    if (op === "journal") { (await import("./journal")).setLocalState(id, "failed"); emit("journal"); }
    return null;
  }
}

async function rawCall(op: { method: string; path: string; json?: unknown }) {
  const { getConnection } = await import("./api");
  const c = getConnection();
  if (!c) throw new ApiError(0, "Not connected");
  const res = await fetch(c.serverUrl + op.path, {
    method: op.method,
    headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" },
    body: op.json === undefined ? undefined : JSON.stringify(op.json),
  }).catch(() => { throw new ApiError(0, "No connection"); });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    reportStatus(res.status, c);
    throw new ApiError(res.status, body?.error ?? `Server error ${res.status}`);
  }
  return body;
}

function onCaptured(u: CaptureUpload, captureId: string, transcript: string | null, reply: string | null, cards: Card[]) {
  updateChat(u.clientId, { state: "sent", transcript, captureId, reply: null });
  putChat({
    id: `${u.clientId}:r`, role: "magnus", kind: "reply", cards, reply, captureId, state: "sent",
    createdAt: new Date(new Date(u.capturedAt).getTime() + 1).toISOString(),
  });
  drop(u.audioUri);
  u.imageUris?.forEach(drop);
  const items = cards.flatMap((c) => ("item" in c ? [c.item] : []));
  if (items.length) cacheItems(items);
  for (const i of items) if (i.remind_at) void scheduleReminder(i);
  emit("chat", "items", "today");
}

export async function undoCapture(chatId: string, captureId: string, cards: Card[]) {
  await api.undo(captureId);
  updateChat(chatId, { undone: true });
  for (const c of cards) if ("item" in c) void cancelReminder(c.item.id);
  await refreshItems();
  emit("chat", "items", "today");
}

/** Pull changed items since the last sync into the phone's cache. */
export async function refreshItems(full = false) {
  const since = full ? undefined : getKv<string>("items.since") ?? undefined;
  const { items, serverTime } = await api.items({ since });
  cacheItems(items);
  setKv("items.since", serverTime);
  emit("items");
  const { cachedItems } = await import("./db");
  void reconcileReminders(cachedItems());
}
