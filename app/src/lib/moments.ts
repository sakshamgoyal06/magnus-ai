import { api } from "./api";
import { emit } from "./bus";
import { cachedItem, cachedItems, cacheItems, getKv, inOutbox, outboxDone, patchCachedItem, removeCachedItem, setKv, waitingPhotos } from "./db";
import { closingDay, timeOnDay } from "./evening";
import { call, cancelItemPhoto, flush, newId, queueItemPhoto } from "./sync";
import type { Pillar } from "./theme";
import type { Item } from "./types";

/** Moments on the phone, newest first, including ones still waiting to be sent. */
export function localMoments(): Item[] {
  return withWaitingPhotos(cachedItems().filter((i) => i.type === "moment" && i.status !== "dropped")).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Items with the photos still on their way, shown from the phone's own copy until the server has them. */
export function withWaitingPhotos(items: Item[]): Item[] {
  const waiting = waitingPhotos();
  if (!waiting.length) return items;
  return items.map((i) => {
    const uris = waiting.filter((w) => w.itemId === i.id).map((w) => w.uri);
    return uris.length ? { ...i, photos: [...(i.photos ?? []), ...uris], photo_links: { ...i.photo_links, ...Object.fromEntries(uris.map((u) => [u, u])) } } : i;
  });
}

/** Photo links last 6 hours. Get fresh ones before that when a moment has photos, so the Journal never shows blanks. */
export async function refreshMomentPhotos(): Promise<void> {
  if (Date.now() - (getKv<number>("moments.links") ?? 0) < 5 * 3_600_000) return;
  if (!cachedItems().some((i) => i.type === "moment" && i.photos?.length)) return;
  const { items } = await api.items({ type: "moment" });
  cacheItems(items);
  setKv("moments.links", Date.now());
  emit("items");
}

/** The day a moment belongs to. Like the journal's, it runs until 4 in the morning. */
export const momentDay = (i: Pick<Item, "created_at">) => closingDay(new Date(i.created_at));

/**
 * Keep a moment: on the phone at once, then on the server (or from the outbox when there's a connection).
 * The id is made here, so sending twice never makes two, and its photos follow by that id.
 */
export async function addMoment(m: { text: string; pillar: Pillar | null; photos?: string[]; at?: Date }): Promise<void> {
  const text = m.text.trim(), photos = m.photos ?? [];
  if (!text && !photos.length) return;
  const id = newId(), at = (m.at ?? new Date()).toISOString();
  cacheItems([{
    id, capture_id: null, type: "moment", list: null, title: text.split("\n")[0]!.slice(0, 120) || "Photo", original_text: text || null, notes: null, pillar: m.pillar,
    status: "active", someday: false, progress: null, pause_reason: null, pause_note: null, resume_trigger: null, paused_at: null, due_date: null,
    remind_at: null, event_start: null, event_end: null, person: null, place: null, source: "app", source_detail: null, url: null, cover_url: null,
    fit: null, rating: null, done_note: null, group_id: null, parent_id: null, goal_id: null, moved_count: 0, completed_at: null, deleted_at: null,
    created_at: at, updated_at: at,
  }]);
  // In the outbox under its own id, so its photos know to wait for it.
  const sent = call<Item>({ method: "POST", path: "/v1/moments", json: { id, text, photo: photos.length > 0, pillar: m.pillar, at } }, id);
  for (const uri of photos) queueItemPhoto(id, uri);
  emit("items");
  await sent;
  // The photos follow on their own; nothing has to wait for the uploads.
  if (photos.length) void flush();
}

export const momentsOn = (day: string) => localMoments().filter((m) => momentDay(m) === day);

/** Only photos, no words: made by adding photos to a day. */
export const photosOnly = (m: Item) => m.title === "Photo" && !m.original_text;

/** Photos added to a day's page. They join that day's photo-only moment while it has room (`max` each), else start one. */
export async function addDayPhotos(day: string, written: Date, photos: string[], max: number): Promise<void> {
  if (!photos.length) return;
  const into = momentsOn(day).find((m) => photosOnly(m) && (m.photos?.length ?? 0) + photos.length <= max);
  if (!into) return addMoment({ text: "", pillar: null, photos, at: timeOnDay(day, new Date(), written) });
  for (const uri of photos) queueItemPhoto(into.id, uri);
  emit("items", "outbox");
  void flush();
}

/** Take a photo off its moment, sent or still waiting. A moment that was only that photo goes with it. */
export async function removeMomentPhoto(id: string, path: string): Promise<void> {
  const waiting = waitingPhotos().find((w) => w.itemId === id && w.uri === path);
  if (waiting) cancelItemPhoto(waiting.id, waiting.uri);
  else patchCachedItem(await api.removeItemPhoto(id, path));
  const m = cachedItem(id);
  if (m && photosOnly(m) && !withWaitingPhotos([m])[0]!.photos?.length) {
    removeCachedItem(id);
    // Never sent: nothing to delete on the server.
    if (inOutbox(id)) outboxDone(id);
    else await call({ method: "DELETE", path: `/v1/items/${id}` });
  }
  emit("items", "outbox");
}
