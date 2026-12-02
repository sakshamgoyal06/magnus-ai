import type { WidgetTaskHandlerProps } from "react-native-android-widget";
import { getKv } from "../lib/db";
import { CaptureWidget, TodayWidget, type WidgetData } from "./widgets";

/** Runs headless when a widget is added, resized or due for its 30-minute refresh. Reads the phone's cache only. */
export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const name = props.widgetInfo.widgetName;
  if (props.widgetAction === "WIDGET_DELETED") return;
  if (name === "Capture") props.renderWidget(CaptureWidget());
  else if (name === "Today") props.renderWidget(TodayWidget(getKv<WidgetData>("widget")));
}
