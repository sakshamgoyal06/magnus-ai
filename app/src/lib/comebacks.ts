import { sharedLoads } from "./sharedLoad";
import * as Notifications from "expo-notifications";
import { getConnection, request, setConnection } from "./api";
import { getKv, setKv } from "./db";
import { CAT_COMEBACK, CH } from "./notify";
import { loadConnection } from "./settings";
import { call } from "./sync";
import type { Item } from "./types";

/**
 * Comebacks on the phone. The server plans each day's pings (the morning brief, nudges before events,
 * "next time you see…" checks) under a budget of 4 a day; the phone schedules them as local
 * notifications so they ring with no signal. Synced when the app opens and in the hourly background task.
 */
export type PingKind = "brief" | "before_event" | "person" | "someday" | "overdue";
export interface Ping {
  id: string; day: string; at: string; kind: PingKind; key: string; title: string; body: string | null; url: string | null;
  item_id: string | null; state: string;
}
export interface Brief { day: string; at: string; title: string; lines: string[]; more: number }
export type RepeatEvery = "day" | "weekday" | "weekend" | "week" | "month";
export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export interface Repeat { every: RepeatEvery; on?: Weekday[] | null; day_of_month?: number | null; time: string; describe?: string; next_at?: string | null }
export type PingAction = "done" | "later" | "stop" | "opened";

export const comebacksApi = {
  pings: (days = 2) => request<{ pings: Ping[]; brief: Brief | null; serverTime: string }>(`/v1/pings?days=${days}`),
  act: (id: string, action: PingAction) => request<{ ping: Ping }>(`/v1/pings/${id}/act`, { method: "POST", json: { action } }),
  brief: () => request<{ brief: Brief }>("/v1/brief"),
  repeat: (itemId: string) => request<{ repeat: Repeat | null }>(`/v1/items/${itemId}/repeat`),
  setRepeat: (itemId: string, r: Omit<Repeat, "describe" | "next_at">) =>
    request<{ item: Item; repeat: Repeat }>(`/v1/items/${itemId}/repeat`, { method: "PUT", json: r }),
  stopRepeat: (itemId: string) => request<{ stopped: boolean; item: Item | null }>(`/v1/items/${itemId}/repeat`, { method: "DELETE" }),
  bringUp: (itemId: string, person: string) => request(`/v1/items/${itemId}/bring-up`, { method: "POST", json: { person } }),
};

const pingId = (p: Pick<Ping, "day" | "key">) => `ping:${p.day}:${p.key}`;
/** Once the server sends the brief, it replaces the phone's old fixed-text daily brief. */
const SERVER_BRIEF = "pings.serverBrief";
export const serverBriefOn = () => getKv<boolean>(SERVER_BRIEF) === true;

/** Make the phone's scheduled pings match the server's plan. Quiet on any failure: what's scheduled stays. */
export const syncPings = (): Promise<void> => load("pings", pullPings, true);
const load = sharedLoads(); // one plan at a time: two at once would schedule the same pings over each other

async function pullPings() {
  if (!getConnection()) setConnection(await loadConnection());
  if (!getConnection()) return;
  const { pings } = await comebacksApi.pings(2);
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const have = new Map(scheduled.filter((n) => n.identifier.startsWith("ping:")).map((n) => [n.identifier, n]));
  const want = new Set<string>();
  for (const p of pings) {
    const id = pingId(p);
    want.add(id);
    const prev = have.get(id);
    // Same words at the same time: leave it. A moved time or new words: schedule it again.
    const same = prev && prev.content.title === p.title && (prev.content.body || null) === (p.body || null)
      && (prev.content.data as Record<string, unknown> | undefined)?.at === p.at;
    if (same) continue;
    await Notifications.scheduleNotificationAsync({
      identifier: id,
      content: {
        title: p.title,
        body: p.body ?? "",
        data: { pingId: p.id, itemId: p.item_id, at: p.at, url: p.url ?? "lifeos://today" },
        ...(p.kind === "person" ? { categoryIdentifier: CAT_COMEBACK } : {}),
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(p.at), channelId: p.kind === "brief" ? CH.rhythm : CH.reminders },
    });
  }
  for (const id of have.keys()) if (!want.has(id)) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
  if (pings.some((p) => p.kind === "brief") || serverBriefOn()) {
    setKv(SERVER_BRIEF, true);
    await Notifications.cancelScheduledNotificationAsync("rhythm:brief").catch(() => {});
  }
}

/** Done / Tomorrow / Stop on a "next time you see…" ping. */
export async function handlePingAction(actionId: string, data: Record<string, unknown> | undefined) {
  const id = typeof data?.pingId === "string" ? data.pingId : null;
  if (!id) return false;
  const action: PingAction | null = actionId === "cb_done" ? "done" : actionId === "cb_later" ? "later" : actionId === "cb_stop" ? "stop" : null;
  if (!action) return false;
  if (!getConnection()) setConnection(await loadConnection());
  // Through the outbox, so a tap with no signal is sent when the phone is back online.
  await call({ method: "POST", path: `/v1/pings/${id}/act`, json: { action } }).catch(() => {});
  return true;
}

/** A tap that opened the app from a ping counts as seen. */
export function markPingOpened(data: Record<string, unknown> | undefined) {
  const id = typeof data?.pingId === "string" ? data.pingId : null;
  if (id) void comebacksApi.act(id, "opened").catch(() => {});
}
