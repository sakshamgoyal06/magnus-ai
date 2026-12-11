import React from "react";
import { FlexWidget, TextWidget } from "react-native-android-widget";
import { palettes } from "../lib/theme";
import type { WidgetData } from "../lib/logic";

export type { WidgetData };

type Hex = `#${string}`;
type Palette = { [K in "bg" | "surface" | "ink" | "muted" | "line" | "action" | "actionInk" | "critical" | "sunk"]: Hex } & { pillar: Record<string, Hex> };
const light = palettes.light as unknown as Palette;
const dark = palettes.dark as unknown as Palette;
const FONT = "Figtree_500Medium";

function Chip({ label, uri, p }: { label: string; uri: string; p: Palette }) {
  return (
    <FlexWidget
      clickAction="OPEN_URI" clickActionData={{ uri }}
      style={{ height: "match_parent", flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: p.sunk, borderRadius: 14 }}
    >
      <TextWidget text={label} style={{ fontSize: 14, color: p.ink, fontFamily: FONT }} />
    </FlexWidget>
  );
}

function CaptureBody({ p }: { p: Palette }) {
  return (
    <FlexWidget style={{ height: "match_parent", width: "match_parent", flexDirection: "row", flexGap: 8, padding: 8, backgroundColor: p.surface, borderRadius: 22 }}>
      <FlexWidget
        clickAction="OPEN_URI" clickActionData={{ uri: "lifeos://chat?capture=text" }}
        style={{ height: "match_parent", flex: 3, justifyContent: "center", paddingHorizontal: 14, backgroundColor: p.sunk, borderRadius: 14 }}
      >
        <TextWidget text="Tell Magnus…" style={{ fontSize: 14, color: p.muted, fontFamily: FONT }} />
      </FlexWidget>
      <Chip label="🎙" uri="lifeos://chat?capture=voice" p={p} />
      <Chip label="📷" uri="lifeos://chat?capture=photo" p={p} />
    </FlexWidget>
  );
}

export function CaptureWidget() {
  return { light: <CaptureBody p={light} />, dark: <CaptureBody p={dark} /> };
}

function TodayBody({ d, p }: { d: WidgetData | null; p: Palette }) {
  const pillarColor = d?.next?.pillar ? p.pillar[d.next.pillar] ?? p.ink : p.ink;
  return (
    <FlexWidget
      clickAction="OPEN_URI" clickActionData={{ uri: "lifeos://today" }}
      style={{ height: "match_parent", width: "match_parent", padding: 14, backgroundColor: p.surface, borderRadius: 22, flexDirection: "column", flexGap: 6 }}
    >
      <TextWidget text="NEXT" style={{ fontSize: 11, color: p.muted, fontFamily: FONT, letterSpacing: 0.08 }} />
      <FlexWidget style={{ flexDirection: "row", alignItems: "center", flexGap: 8, width: "match_parent" }}>
        <FlexWidget style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: pillarColor }} />
        <TextWidget text={d?.next?.title ?? "Open LifeOS to plan your day"} maxLines={1} truncate="END"
          style={{ fontSize: 16, color: p.ink, fontFamily: FONT }} />
      </FlexWidget>
      {d?.event ? (
        <TextWidget text={`${d.event.when}  ${d.event.title}`} maxLines={1} truncate="END"
          style={{ fontSize: 13, color: p.ink, fontFamily: FONT }} />
      ) : null}
      {(d?.due ?? []).slice(0, d?.event ? 2 : 3).map((x, i) => (
        <TextWidget key={i} text={`${x.when ? x.when + "  " : "• "}${x.title}`} maxLines={1} truncate="END"
          style={{ fontSize: 13, color: p.muted, fontFamily: FONT }} />
      ))}
      <FlexWidget style={{ flexDirection: "row", flexGap: 8, marginTop: 4, width: "match_parent" }}>
        <FlexWidget clickAction="OPEN_URI" clickActionData={{ uri: "lifeos://what-now" }}
          style={{ backgroundColor: p.action, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 6 }}>
          <TextWidget text="What now?" style={{ fontSize: 13, color: p.actionInk, fontFamily: FONT }} />
        </FlexWidget>
        <FlexWidget clickAction="OPEN_URI" clickActionData={{ uri: "lifeos://chat?capture=voice" }}
          style={{ backgroundColor: p.sunk, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 6 }}>
          <TextWidget text="🎙 Talk" style={{ fontSize: 13, color: p.ink, fontFamily: FONT }} />
        </FlexWidget>
        {d?.unsorted ? (
          // The Unsorted tray lives on Today: things Magnus wasn't sure where to file.
          <FlexWidget clickAction="OPEN_URI" clickActionData={{ uri: "lifeos://today" }}
            style={{ backgroundColor: p.sunk, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 6 }}>
            <TextWidget text={`${d.unsorted} to sort`} style={{ fontSize: 13, color: p.action, fontFamily: FONT }} />
          </FlexWidget>
        ) : null}
      </FlexWidget>
    </FlexWidget>
  );
}

export function TodayWidget(d: WidgetData | null) {
  return { light: <TodayBody d={d} p={light} />, dark: <TodayBody d={d} p={dark} /> };
}
