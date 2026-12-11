import { requestWidgetUpdate, type WidgetInfo } from "react-native-android-widget";
import { api, getConnection, setConnection } from "../lib/api";
import { todaysEvents } from "../lib/calendar";
import { getKv, outboxCount, setKv } from "../lib/db";
import { widgetData, ymd, type WidgetData } from "../lib/logic";
import { loadConnection } from "../lib/settings";
import type { Item, Today, WhatNowPick } from "../lib/types";
import { TodayWidget, type Place, type WidgetName } from "./widgets";

/** Where a widget sits, for its capture links: name, id and the voice language picked in the app. */
export function place(info: Pick<WidgetInfo, "widgetName" | "widgetId" | "height">): Place {
  return { name: info.widgetName as WidgetName, id: info.widgetId, height: info.height, lang: getKv<string>("voice.lang") ?? "en-IN" };
}

/** The last What now? pick, only if it was made today (yesterday's pick is stale on the home screen). */
export function todaysPick(now = new Date()): WhatNowPick | null {
  return getKv<string>("whatNow.day") === ymd(now) ? getKv<WhatNowPick>("whatNow.last") : null;
}
export function rememberPick(pick: WhatNowPick | null) {
  setKv("whatNow.last", pick);
  setKv("whatNow.day", ymd(new Date()));
}

async function build(today: Today | null, unsorted: { items: Item[] } | null, now: Date): Promise<WidgetData> {
  const events = await todaysEvents(now).catch(() => []);
  return widgetData({ today, pick: todaysPick(now), events, unsorted: unsorted?.items.length ?? 0, queued: outboxCount(), now });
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
  const data = await build(today, unsorted, now);
  setKv("widget", data);
  return data;
}

/** Redraw every Today widget with fresh data (after a capture from any widget changed the day). */
export async function refreshTodayWidgets() {
  await render(await fetchTodayWidget());
}
