import type { WidgetTaskHandlerProps } from "react-native-android-widget";
import { getKv } from "../lib/db";
import type { WidgetData } from "../lib/logic";
import { fetchTodayWidget } from "./update";
import { CaptureWidget, TodayWidget } from "./widgets";

/**
 * Runs headless when a widget is added, resized or due for its 30-minute refresh. The Today card draws
 * from the cache straight away, then fetches fresh data and redraws, so it stays right with the app closed.
 */
export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const name = props.widgetInfo.widgetName;
  if (props.widgetAction === "WIDGET_DELETED" || props.widgetAction === "WIDGET_CLICK") return;
  if (name === "Capture") { props.renderWidget(CaptureWidget()); return; }
  if (name !== "Today") return;
  props.renderWidget(TodayWidget(getKv<WidgetData>("widget")));
  try {
    props.renderWidget(TodayWidget(await fetchTodayWidget()));
  } catch { /* keep the cached card */ }
}
