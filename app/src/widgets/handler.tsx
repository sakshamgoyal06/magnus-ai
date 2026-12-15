import type { WidgetTaskHandlerProps } from "react-native-android-widget";
import { getKv } from "../lib/db";
import type { WidgetData } from "../lib/logic";
import { parseQuick, sendQuick } from "./quick";
import { fetchTodayWidget, notNowFromWidget, place, refreshTodayWidgets } from "./update";
import { CaptureWidget, MicWidget, TodayWidget, type Flash } from "./widgets";

/** How long Magnus's answer stays on the widget before it goes back to normal. */
const FLASH_MS = 5_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Runs headless (the app needn't be open) when a widget is added, resized, due for its 30-minute
 * refresh, or when a capture comes back from the widget's sheet or camera (QUICK_CAPTURE).
 */
export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const { widgetAction, widgetInfo } = props;
  if (widgetAction === "WIDGET_DELETED") return;
  const at = place(widgetInfo);
  const draw = (flash?: Flash | null) => {
    if (at.name === "Capture") props.renderWidget(CaptureWidget(at, flash));
    else if (at.name === "Mic") props.renderWidget(MicWidget(at, flash));
    else if (at.name === "Today") props.renderWidget(TodayWidget(getKv<WidgetData>("widget"), at, flash));
  };

  if (widgetAction === "WIDGET_CLICK" && props.clickAction === "NOT_NOW") {
    // Not now on the One thing widget: rest that item, learn the skip, show the next pick.
    const data = (props.clickActionData ?? {}) as { logId?: string | null; itemId?: string | null };
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    try {
      const fresh = await notNowFromWidget(str(data.logId), str(data.itemId));
      props.renderWidget(TodayWidget(fresh, at));
    } catch { draw(null); }
    return;
  }

  if (widgetAction === "WIDGET_CLICK") {
    const q = props.clickAction === "QUICK_CAPTURE" ? parseQuick(props.clickActionData) : null;
    if (!q) return;
    draw({ state: "sending", said: q.text ?? "📷 Photo", reply: null });
    let flash: Flash;
    try { flash = await sendQuick(q); } catch (e) { flash = { state: "failed", said: q.text ?? null, reply: e instanceof Error ? e.message : "Something went wrong" }; }
    draw(flash);
    // While the answer shows, bring the Today card up to date with what was just filed.
    // (A Today widget mustn't be redrawn under its own answer: it just fetches, and redraws after.)
    const refresh = at.name === "Today" ? fetchTodayWidget() : refreshTodayWidgets();
    await Promise.all([sleep(FLASH_MS), refresh.catch(() => {})]);
    draw(null);
    return;
  }

  draw(null);
  if (at.name === "Today") {
    try {
      const fresh = await fetchTodayWidget();
      props.renderWidget(TodayWidget(fresh, at));
    } catch { /* keep the cached card */ }
  }
}
