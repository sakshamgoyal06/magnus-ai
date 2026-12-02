import { requestWidgetUpdate } from "react-native-android-widget";
import { outboxCount, setKv } from "../lib/db";
import { whenLabel } from "../lib/logic";
import type { Today, WhatNowPick } from "../lib/types";
import { TodayWidget, type WidgetData } from "./widgets";

/** Called after Today or What now? loads, so the home-screen widget shows the same thing. */
export async function updateTodayWidget(today: Today | null, pick: WhatNowPick | null) {
  const now = new Date();
  const data: WidgetData = {
    next: pick ? { title: pick.item.title, why: pick.why, pillar: pick.item.pillar } : today?.focusItems[0]
      ? { title: today.focusItems[0].title, why: "focus", pillar: today.focusItems[0].pillar } : null,
    due: (today?.due ?? []).slice(0, 3).map((i) => ({ title: i.title, when: whenLabel(i, now) })),
    queued: outboxCount(),
    updatedAt: now.toISOString(),
  };
  setKv("widget", data);
  try {
    await requestWidgetUpdate({ widgetName: "Today", renderWidget: () => TodayWidget(data) });
  } catch { /* no widget placed */ }
}
