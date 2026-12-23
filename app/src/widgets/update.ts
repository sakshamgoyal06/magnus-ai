import { requestWidgetUpdate, type WidgetInfo } from "react-native-android-widget";
import { api, getConnection, setConnection } from "../lib/api";
import { todaysEvents } from "../lib/calendar";
import { getKv, outboxWaiting, setKv } from "../lib/db";
import { pickIsStale, widgetData, widgetMinutesFree, ymd, type WidgetData } from "../lib/logic";
import { loadConnection } from "../lib/settings";
import type { Item, Today, WhatNowPick, WhatNowResult } from "../lib/types";
import { TodayWidget, type Place, type WidgetName } from "./widgets";

/** Where a widget sits, for its capture links: name, id and the voice language picked in the app. */
export function place(info: Pick<WidgetInfo, "widgetName" | "widgetId" | "height">): Place {
  return { name: info.widgetName as WidgetName, id: info.widgetId, height: info.height, lang: getKv<string>("voice.lang") ?? "en-IN" };
}

/** The last What now? pick, only if it was made today (yesterday's pick is stale on the home screen). */
export function todaysPick(now = new Date()): WhatNowPick | null {
  return getKv<string>("whatNow.day") === ymd(now) ? getKv<WhatNowPick>("whatNow.last") : null;
}
/** Keep a pick for the widget, with its log row (so Do it / Not now on the widget teach What now too). */
export function rememberPick(pick: WhatNowPick | null, logId: string | null = null, firstStep: string | null = null) {
  setKv("whatNow.last", pick ? { ...pick, firstStep: firstStep ?? pick.firstStep ?? null } : null);
  setKv("whatNow.logId", pick ? logId : null);
  setKv("whatNow.day", ymd(new Date()));
  setKv("whatNow.at", new Date().toISOString());
}
const keep = (r: WhatNowResult) => rememberPick(r.pick, r.logId ?? null, r.firstStep ?? null);

async function build(today: Today | null, unsorted: { items: Item[] } | null, now: Date, events?: Awaited<ReturnType<typeof todaysEvents>>): Promise<WidgetData> {
  const evs = events ?? (await todaysEvents(now).catch(() => []));
  const pick = todaysPick(now);
  return widgetData({
    today, pick, logId: pick ? getKv<string>("whatNow.logId") : null,
    events: evs, unsorted: unsorted?.items.length ?? 0, queued: outboxWaiting(), now,
  });
}

async function render(data: WidgetData) {
  setKv("widget", data);
  try {
    await requestWidgetUpdate({ widgetName: "Today", renderWidget: (info) => TodayWidget(data, place(info)) });
  } catch { /* no widget placed */ }
}

/** Called from inside the app (Today, What now?, the Unsorted tray) after they load, using the phone's cache. */
export async function updateTodayWidget(today: Today | null = getKv<Today>("today")) {
  await render(await build(today, getKv<{ items: Item[] }>("unsorted"), new Date()));
}

/**
 * Runs with the app closed (widget added, resized, the 30-minute refresh, after a widget capture): fetch
 * Today and the Unsorted tray from the server, fall back to the cache when offline, and read the phone
 * calendar for the next event.
 */
export async function fetchTodayWidget(): Promise<WidgetData> {
  if (!getConnection()) setConnection(await loadConnection());
  const now = new Date();
  const [today, unsorted] = await Promise.all([
    getConnection()
      ? api.today().then((t) => { setKv("today", t); return t; }).catch(() => getKv<Today>("today"))
      : getKv<Today>("today"),
    getConnection()
      ? api.unsorted().then((u) => { setKv("unsorted", u); return u; }).catch(() => getKv<{ items: Item[] }>("unsorted"))
      : getKv<{ items: Item[] }>("unsorted"),
  ]);
  const events = await todaysEvents(now).catch(() => []);
  // A fresh pick only when there's none from today or it's over 3 hours old: the widget shouldn't reshuffle.
  if (getConnection() && pickIsStale(getKv<string>("whatNow.day") === ymd(now) ? getKv<string>("whatNow.at") : null, now)) {
    await api.whatNow({ minutesFree: widgetMinutesFree(events, now), notNow: [] }).then(keep).catch(() => {});
  }
  const data = await build(today, unsorted, now, events);
  setKv("widget", data);
  return data;
}

/**
 * Not now, tapped on the widget (runs headless): tell What now, so the item rests for 3 hours and the
 * skip is learned, then put the next pick on the widget.
 */
export async function notNowFromWidget(logId: string | null, itemId: string | null): Promise<WidgetData> {
  if (!getConnection()) setConnection(await loadConnection());
  const now = new Date();
  if (getConnection()) {
    if (logId) await api.whatNowAct(logId, "not_now").catch(() => {});
    const events = await todaysEvents(now).catch(() => []);
    await api.whatNow({ minutesFree: widgetMinutesFree(events, now), notNow: itemId ? [itemId] : [] })
      .then(keep)
      .catch(() => rememberPick(null));
  }
  return fetchTodayWidget();
}

/** Redraw every Today widget with fresh data (after a capture from any widget changed the day). */
export async function refreshTodayWidgets() {
  await render(await fetchTodayWidget());
}
