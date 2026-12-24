import { emit } from "./bus";
import { cachedItems, cacheItems } from "./db";
import { closingDay } from "./evening";
import { call, newId } from "./sync";
import type { Pillar } from "./theme";
import type { Item } from "./types";

/** Moments on the phone, newest first, including ones still waiting to be sent. */
export function localMoments(): Item[] {
  return cachedItems().filter((i) => i.type === "moment" && i.status !== "dropped").sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** The day a moment belongs to. Like the journal's, it runs until 4 in the morning. */
export const momentDay = (i: Pick<Item, "created_at">) => closingDay(new Date(i.created_at));

/**
 * Keep a moment: on the phone at once, then on the server (or from the outbox when there's a connection).
 * The id is made here, so sending twice never makes two, and photos can be added to it by that id.
 */
export async function addMoment(m: { text: string; pillar: Pillar | null }): Promise<void> {
  const text = m.text.trim();
  if (!text) return;
  const id = newId(), at = new Date().toISOString();
  cacheItems([{
    id, capture_id: null, type: "moment", list: null, title: text.split("\n")[0]!.slice(0, 120), original_text: text, notes: null, pillar: m.pillar,
    status: "active", someday: false, progress: null, pause_reason: null, pause_note: null, resume_trigger: null, paused_at: null, due_date: null,
    remind_at: null, event_start: null, event_end: null, person: null, place: null, source: "app", source_detail: null, url: null, cover_url: null,
    fit: null, rating: null, done_note: null, group_id: null, parent_id: null, goal_id: null, moved_count: 0, completed_at: null, deleted_at: null,
    created_at: at, updated_at: at,
  }]);
  emit("items");
  await call<Item>({ method: "POST", path: "/v1/moments", json: { id, text, pillar: m.pillar, at } });
}
