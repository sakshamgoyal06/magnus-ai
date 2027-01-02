import { emit } from "./bus";
import { cachedItem, patchCachedItem } from "./db";
import { doneOn } from "./evening";
import { cancelReminder, scheduleReminder } from "./notify";
import { syncGeofences } from "./places";
import { call } from "./sync";
import type { Item, PauseReason, Rating, ResumeTrigger } from "./types";

/** Item actions used across screens. Optimistic on the phone's cache, queued if offline. */
function optimistic(id: string, patch: Partial<Item>) {
  const cur = cachedItem(id);
  if (cur) patchCachedItem({ ...cur, ...patch, updated_at: new Date().toISOString() });
  emit("items", "today");
}

/** Keep the server's answer: a repeating thing marked done comes back open, at its next time. */
function settle(item: Item | null) {
  if (!item?.id) return;
  patchCachedItem(item);
  if (item.status === "active" && item.remind_at) void scheduleReminder(item);
}

/** `day`: the day it was done for, when closing a day that is already over. */
export async function markDone(item: Pick<Item, "id"> & Partial<Pick<Item, "remind_at">>, rating?: Rating, note?: string, day?: string) {
  const { at, ahead } = doneOn(day, item.remind_at ?? null, new Date());
  // A repeat waiting for its next day keeps that reminder: only the day being closed is ticked.
  if (!ahead) {
    optimistic(item.id, { status: "done", completed_at: at, rating: rating ?? null });
    void cancelReminder(item.id);
  }
  settle(await call<Item>({ method: "POST", path: `/v1/items/${item.id}/status`, json: { action: "done", rating, note, day } }));
  emit("today", "items");
  void syncGeofences();
}
export async function startItem(id: string) {
  optimistic(id, { status: "doing" });
  await call({ method: "POST", path: `/v1/items/${id}/status`, json: { action: "start" } });
  emit("today", "items");
}
export async function pauseItem(id: string, reason: PauseReason, note?: string, resume?: ResumeTrigger) {
  optimistic(id, { status: "paused", pause_reason: reason });
  void cancelReminder(id);
  await call({ method: "POST", path: `/v1/items/${id}/status`, json: { action: "pause", reason, note, resume } });
  emit("today", "items");
}
export async function resumeItem(id: string) {
  optimistic(id, { status: "active", pause_reason: null });
  await call({ method: "POST", path: `/v1/items/${id}/status`, json: { action: "resume" } });
  emit("today", "items");
}
export async function dropItem(id: string, note?: string) {
  optimistic(id, { status: "dropped" });
  void cancelReminder(id);
  await call({ method: "POST", path: `/v1/items/${id}/status`, json: { action: "drop", note } });
  emit("today", "items");
}
export async function reopenItem(id: string, day?: string) {
  optimistic(id, { status: "active", completed_at: null });
  settle(await call<Item>({ method: "POST", path: `/v1/items/${id}/status`, json: { action: "reopen", day } }));
  emit("today", "items");
}
export async function logProgress(id: string, b: { add?: number; set?: number; stage?: string }) {
  await call({ method: "POST", path: `/v1/items/${id}/progress`, json: b });
  emit("today", "items");
}
export async function editItem(id: string, patch: Record<string, unknown>) {
  await call({ method: "PATCH", path: `/v1/items/${id}`, json: patch });
  emit("today", "items");
}
export async function moveToSomeday(id: string, someday = true) {
  optimistic(id, { someday });
  await call({ method: "PATCH", path: `/v1/items/${id}`, json: { someday } });
  emit("today", "items", "week");
}
