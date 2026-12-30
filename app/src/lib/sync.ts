import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { Alert, AppState } from "react-native";
import { api, ApiError, canStream, diagnose, isLimited, isOffline, reportStatus, StoppedError, type CaptureUpload } from "./api";
import { emit } from "./bus";
import {
  cacheItems, chatRow, dueOutbox, enqueue, enqueueText, getKv, inOutbox, nextOutboxAt, outboxDone, outboxFailed, outboxRetryNow, patchCachedItem, putChat, sendingNow, setKv, updateChat, waitingText, type ChatRow,
} from "./db";
import type { TextOp } from "./autosave";
import { appendLive, endLive, resetLive, startLive, stopReply } from "./live";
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
  listSlug?: string | null;
  /** The brain dump from closing the day: save all of it, ask nothing. */
  bedtime?: boolean;
}

/** Send whatever is waiting now instead of at the next back-off step (the "Try now" button). */
export function sendQueuedNow() {
  outboxRetryNow();
  return flush();
}

/** Every capture goes through the outbox first, so nothing is lost offline. */
export async function capture(c: NewCapture, opts: { replaces?: string; sortAt?: string; edited?: boolean } = {}): Promise<string> {
  const clientId = newId();
  const capturedAt = new Date().toISOString();
  const audioUri = c.audioUri ? keep(c.audioUri, `${clientId}.m4a`) : null;
  const imageUris = (c.imageUris ?? []).map((u, i) => keep(u, `${clientId}-${i}.jpg`));
  putChat({
    id: clientId, role: "me", kind: c.kind, text: c.text ?? c.sharedUrl ?? null, imageUris, audioUri,
    state: "sending", createdAt: opts.sortAt ?? capturedAt, replaces: opts.replaces ?? null, edited: opts.edited,
  });
  const upload: CaptureUpload = {
    clientId, kind: c.kind, text: c.text, sharedUrl: c.sharedUrl, sharedApp: c.sharedApp, listSlug: c.listSlug, capturedAt, audioUri, imageUris,
    sortAt: opts.sortAt, bedtime: c.bedtime,
  };
  enqueue(clientId, "capture", upload);
  emit("chat", "outbox");
  void flush();
  return clientId;
}

/** Status changes, progress, edits: try now, queue if offline. Returns the server's answer when online. */
export async function call<T>(op: { method: "POST" | "PATCH" | "DELETE" | "PUT"; path: string; json?: unknown }, id = newId()): Promise<T | null> {
  enqueue(id, "call", op);
  emit("outbox");
  const r = await runOne(id, "call", op);
  return typeof r === "symbol" ? null : ((r as T) ?? null);
}

/** The same, for words that must not get lost: null still means kept for later, but a no from the server is an error. */
export async function callOrThrow<T>(op: { method: "POST" | "PATCH" | "DELETE" | "PUT"; path: string; json?: unknown }, id = newId()): Promise<T | null> {
  enqueue(id, "call", op);
  emit("outbox");
  const r = await runOne(id, "call", op);
  if (typeof r === "symbol") return null;
  if (r == null) throw new Error("LifeOS couldn't take that just now. Your words are still here, so try again in a bit.");
  return r as T;
}

/**
 * Words from a box that saves itself (see useAutosave). They're in the queue on the phone before this returns, so the
 * page or the app can close right after. Newer words replace older ones still waiting, and one thing's words are sent
 * one at a time, so an old version can never land on top of a new one.
 */
export async function saveText<T>(path: string, json: Record<string, unknown>, opts: { method?: TextOp["method"]; key?: string } = {}): Promise<T | null> {
  const id = newId();
  const op: TextOp = { key: opts.key ?? path, method: opts.method ?? "PATCH", path, json };
  enqueueText(id, op);
  emit("outbox");
  const r = await runOne(id, "text", op);
  if (refusedText.has(op.key)) throw new Error("Not saved"); // the box keeps the words and tries again
  return typeof r === "symbol" ? null : ((r as T) ?? null);
}
/** What's stored, with words written on this phone and not on the server yet put back on top. */
export function withWaitingText<T extends object>(key: string, stored: T): T {
  return Object.assign({}, stored, ...waitingText().filter((w) => w.op.key === key).map((w) => w.op.json)) as T;
}
/** Resolves once the words on their way right now have landed or failed: read the thing again after this. */
export const textLanded = (key: string): Promise<unknown> => sendingText.get(key) ?? Promise.resolve();

const itemKey = (id: string) => `/v1/items/${id}`;
const sendingText = new Map<string, Promise<unknown>>();
const refusedText = new Set<string>();
function sendText(id: string, key: string): Promise<unknown> {
  const before = sendingText.get(key);
  const mine = (async () => {
    await before?.catch(() => {});
    // Already sent, or newer words took its place. The queue has the newest version, not what we were called with.
    const row = waitingText().find((w) => w.id === id);
    if (!row) return null;
    const res = await rawCall(row.op, 30_000);
    outboxDone(id);
    refusedText.delete(key);
    return res;
  })();
  sendingText.set(key, mine);
  const clear = () => { if (sendingText.get(key) === mine) sendingText.delete(key); };
  mine.then(clear, clear);
  return mine;
}

/** A photo for an item, kept on the phone until it's sent. It goes after the item itself. Call flush() to send. */
export function queueItemPhoto(itemId: string, uri: string) {
  const id = newId();
  enqueue(id, "itemPhoto", { itemId, uri: keep(uri, `${id}.jpg`) });
}
/** Changed their mind before it was sent. */
export function cancelItemPhoto(id: string, uri: string) {
  outboxDone(id);
  drop(uri);
  emit("items", "outbox");
}

let flushing: Promise<void> | null = null;
export function flush(): Promise<void> {
  if (!flushing) flushing = doFlush().finally(() => { flushing = null; });
  return flushing;
}

async function doFlush() {
  // Look again after each one, so a message sent while an earlier one was being answered goes straight after it.
  const tried = new Set<string>();
  for (;;) {
    const row = dueOutbox().find((r) => !tried.has(r.id));
    if (!row) break;
    tried.add(row.id);
    const ok = await runOne(row.id, row.op, JSON.parse(row.payload), row.attempts);
    // Phone offline or server down: the rest would fail too. A single failed upload doesn't hold up the others.
    if (ok === OFFLINE) break;
  }
  emit("outbox");
  scheduleRetry();
}

// Retry on its own: wake up when the next queued item is due, as long as LifeOS is open. Leaving and
// coming back, the network returning and "Try now" still send straight away.
let retryTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleRetry() {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (AppState.currentState !== "active") return;
  const at = nextOutboxAt();
  if (at == null) return;
  retryTimer = setTimeout(() => { retryTimer = null; void flush(); }, Math.max(1_000, at - Date.now()));
}
AppState.addEventListener("change", (s) => {
  if (s !== "active" && retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
});

const OFFLINE = Symbol("offline");
const LATER = Symbol("later");

/** A photo or recording that's no longer on the phone can never be sent; say so instead of retrying forever. */
function missingFile(u: Pick<CaptureUpload, "imageUris" | "audioUri">): string | null {
  const uris = [...(u.imageUris ?? []), ...(u.audioUri ? [u.audioUri] : [])];
  for (const uri of uris) {
    try { if (!new File(uri).exists) return uri === u.audioUri ? "The voice recording is no longer on this phone" : "The photo is no longer on this phone"; }
    catch { /* can't tell: try the upload */ }
  }
  return null;
}

async function runOne(id: string, op: string, payload: any, attempts = 0): Promise<unknown> {
  sendingNow.add(id);
  try {
    return await sendOne(id, op, payload, attempts);
  } finally {
    sendingNow.delete(id);
    emit("outbox"); // the strip goes (or comes) with this one's result, not with the next thing sent
  }
}

async function sendOne(id: string, op: string, payload: any, attempts: number): Promise<unknown> {
  try {
    if (op === "capture") {
      const u = payload as CaptureUpload;
      const gone = missingFile(u);
      if (gone) throw new ApiError(410, gone);
      const res = canStream(u) ? await streamCapture(u) : await api.capture(u);
      onCaptured(u, res.captureId, res.transcript, res.reply, res.cards);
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
    if (op === "itemPhoto") {
      const u = payload as { itemId: string; uri: string };
      if (inOutbox(u.itemId)) {
        // Its item isn't on the server yet. When that one is on its way now, a flush follows it.
        if (!sendingNow.has(u.itemId)) outboxFailed(id, attempts, Date.now() + backoffMs(1), "Waiting for what it belongs to");
        return LATER;
      }
      const gone = missingFile({ imageUris: [u.uri] });
      if (gone) throw new ApiError(410, gone);
      const item = await api.addItemPhoto(u.itemId, id, u.uri);
      patchCachedItem(item);
      outboxDone(id);
      drop(u.uri);
      emit("items");
      return item;
    }
    if (op === "call") {
      const res = await rawCall(payload);
      outboxDone(id);
      // A day closed with no connection: Magnus has read it now.
      if ((payload as { path?: string }).path === "/v1/day/close") emit("journal");
      if (res && typeof res === "object" && "id" in (res as object) && "type" in (res as object)) {
        cacheItems([res as Item]);
        emit("items");
      }
      return res;
    }
    if (op === "text") {
      const res = await sendText(id, (payload as TextOp).key);
      if (res && typeof res === "object" && "id" in res && "type" in res) cacheItems([withWaitingText((payload as TextOp).key, res as Item)]);
      return res;
    }
    outboxDone(id);
    return null;
  } catch (e) {
    if (op === "capture") endLive(id);
    if (e instanceof StoppedError) {
      // Stopped by the person: don't send it again. What Magnus wrote so far stays (see streamCapture).
      outboxDone(id);
      return null;
    }
    let msg = e instanceof Error ? e.message : String(e);
    if (isOffline(e)) {
      const what = op === "itemPhoto" ? "photo" : op === "capture" ? ((payload as CaptureUpload).imageUris?.length ? "photo" : (payload as CaptureUpload).audioUri ? "voice" : "message") : "message";
      const why = await diagnose(e, what);
      // Photo storage not set up yet must not hold up everything behind it.
      if (op === "itemPhoto" && e instanceof ApiError && e.status === 503) why.blocking = false;
      msg = why.message;
      const n = attempts + 1;
      outboxFailed(id, n, Date.now() + backoffMs(n), msg);
      // Keep the real reason on the bubble, so a photo that never leaves the phone says why.
      if (op === "capture") { updateChat(id, { state: "queued", reply: msg }); emit("chat"); }
      if (op === "journal") { (await import("./journal")).setLocalState(id, "queued"); emit("journal"); }
      return why.blocking ? OFFLINE : LATER;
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
    if (op === "itemPhoto") {
      drop((payload as { uri: string }).uri);
      emit("items");
      if (!(e instanceof ApiError && e.status === 404)) Alert.alert("A photo couldn't be kept", msg); // 404: its item was deleted
    }
    // Said once per thing, not at every pause. The words stay in the box.
    if (op === "text" && !(e instanceof ApiError && e.status === 404)) {
      const { key } = payload as TextOp;
      if (!refusedText.has(key)) { refusedText.add(key); Alert.alert("What you wrote couldn't be saved", msg); }
    }
    if (op === "capture") { updateChat(id, { state: "failed", reply: msg }); emit("chat"); }
    if (op === "journal") { (await import("./journal")).setLocalState(id, "failed"); emit("journal"); }
    return null;
  }
}

async function rawCall(op: { method: string; path: string; json?: unknown }, timeoutMs?: number) {
  const { getConnection } = await import("./api");
  const c = getConnection();
  if (!c) throw new ApiError(0, "Not connected");
  const startedAt = Date.now();
  const stop = new AbortController();
  const timer = timeoutMs ? setTimeout(() => stop.abort(), timeoutMs) : null;
  const res = await fetch(c.serverUrl + op.path, {
    method: op.method, signal: stop.signal,
    headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" },
    body: op.json === undefined ? undefined : JSON.stringify(op.json),
  }).catch((e) => {
    throw new ApiError(0, "No connection", { startedAt, timedOut: stop.signal.aborted, detail: e instanceof Error ? e.message : undefined });
  }).finally(() => { if (timer) clearTimeout(timer); });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    reportStatus(res.status, c);
    throw new ApiError(res.status, body?.error ?? `Server error ${res.status}`);
  }
  return body;
}

/** Send a typed message the streaming way: the answer shows word by word, and stop works. */
async function streamCapture(u: CaptureUpload) {
  const stop = new AbortController();
  startLive(u.clientId, stop);
  try {
    return await api.captureStream(u, {
      signal: stop.signal,
      onText: (d) => appendLive(u.clientId, d),
      onReset: () => resetLive(u.clientId),
    });
  } catch (e) {
    if (e instanceof StoppedError) {
      // Keep what Magnus had written, marked as stopped, like Claude does. Nothing was saved on the server.
      const partial = endLive(u.clientId);
      updateChat(u.clientId, { state: "stopped", reply: null });
      putChat({
        id: `${u.clientId}:r`, role: "magnus", kind: "reply", reply: partial.trim() || null, cards: [], state: "stopped",
        createdAt: new Date(new Date(u.sortAt ?? u.capturedAt).getTime() + 1).toISOString(),
      });
      emit("chat");
    }
    throw e;
  }
}

function onCaptured(u: CaptureUpload, captureId: string, transcript: string | null, reply: string | null, cards: Card[]) {
  updateChat(u.clientId, { state: "sent", transcript, captureId, reply: null });
  putChat({
    id: `${u.clientId}:r`, role: "magnus", kind: "reply", cards, reply, captureId, state: "sent",
    createdAt: new Date(new Date(u.sortAt ?? u.capturedAt).getTime() + 1).toISOString(),
  });
  endLive(u.clientId);
  // Edited or retried while it was on its way: the answer belongs to a version nobody is looking at,
  // so take back whatever it filed.
  const mine = chatRow(u.clientId);
  if (mine?.hidden) {
    updateChat(`${u.clientId}:r`, { hidden: true });
    void takeBack(`${u.clientId}:r`, captureId, cards);
  }
  drop(u.audioUri);
  u.imageUris?.forEach(drop);
  const items = cards.flatMap((c) => ("item" in c && c.item ? [c.item] : []));
  if (items.length) cacheItems(items);
  for (const i of items) if (i.remind_at) void scheduleReminder(i);
  // A pin from chat: pull places so the map, Take me there and place reminders know it.
  if (cards.some((c) => c.kind === "mode")) void import("./modes").then((m) => m.followMode()).catch(() => {});
  if (cards.some((c) => c.kind === "place")) void import("./places").then((p) => p.syncPlaces()).catch(() => {});
  emit("chat", "items", "today");
}

export async function undoCapture(chatId: string, captureId: string, cards: Card[]) {
  await api.undo(captureId);
  updateChat(chatId, { undone: true });
  for (const c of cards) if ("item" in c && c.item) void cancelReminder(c.item.id);
  // A day write-up kept in the journal is gone from the server now: take the phone's copy too.
  if (cards.some((c) => c.kind === "journal")) {
    const { removeChatEntries } = await import("./journal");
    removeChatEntries(captureId);
    emit("journal");
  }
  await refreshItems();
  if (cards.some((c) => c.kind === "mode")) void import("./modes").then((m) => m.followMode()).catch(() => {});
  emit("chat", "items", "today");
}

/** Pull changed items since the last sync into the phone's cache. */
export async function refreshItems(full = false) {
  const since = full ? undefined : getKv<string>("items.since") ?? undefined;
  const { items, serverTime } = await api.items({ since });
  const waiting = new Set(waitingText().map((w) => w.op.key));
  cacheItems(items.map((i) => (waiting.has(itemKey(i.id)) ? withWaitingText(itemKey(i.id), i) : i)));
  setKv("items.since", serverTime);
  emit("items");
  const { cachedItems } = await import("./db");
  void reconcileReminders(cachedItems());
  // Places ride along: cheap, and keeps place reminders and the map current.
  void import("./places").then((p) => p.syncPlaces()).catch(() => {});
}

/** Undo a capture's cards, and if the phone is offline, queue the undo for later. */
async function takeBack(chatId: string, captureId: string, cards: Card[]) {
  try {
    await undoCapture(chatId, captureId, cards);
  } catch {
    updateChat(chatId, { undone: true });
    for (const c of cards) if ("item" in c && c.item) void cancelReminder(c.item.id);
    void call({ method: "POST", path: `/v1/captures/${captureId}/undo` }).catch(() => {});
    emit("chat", "items", "today");
  }
}

/** What to send again for a turn: the words, or the shared link. Photos and recordings aren't kept after sending. */
export function resendable(row: ChatRow): NewCapture | null {
  if (row.imageUris.length || (row.audioUri && !row.transcript)) return null;
  if (row.kind === "share") return row.text ? { kind: "share", sharedUrl: row.text } : null;
  const words = (row.text ?? row.transcript ?? "").trim();
  if (!words) return null;
  return { kind: row.kind === "voice" ? "voice" : "text", text: words };
}

/**
 * Edit or Retry: send a turn again as a new version. The old version stays on the phone (‹ 1/2 ›),
 * and whatever it filed is undone so nothing is saved twice. The new version keeps the turn's place.
 */
export async function replaceTurn(head: ChatRow, next: NewCapture, how: "edit" | "retry"): Promise<string> {
  stopReply(head.id);
  outboxDone(head.id); // not sent yet: never send the old words
  updateChat(head.id, { hidden: true });
  updateChat(`${head.id}:r`, { hidden: true });
  const reply = chatRow(`${head.id}:r`);
  if (reply?.captureId && !reply.undone) void takeBack(reply.id, reply.captureId, reply.cards);
  const id = await capture(next, { replaces: head.id, sortAt: head.createdAt, edited: how === "edit" });
  emit("chat");
  return id;
}

/** Thumbs up or down on an answer. The same thumb again clears it. */
export function rateReply(row: ChatRow, rating: "up" | "down", note?: string) {
  const next = row.feedback === rating && !note ? null : rating;
  updateChat(row.id, { feedback: next });
  emit("chat");
  if (row.captureId) void call({ method: "POST", path: `/v1/captures/${row.captureId}/feedback`, json: { rating: next, note: note ?? null } }).catch(() => {});
}
