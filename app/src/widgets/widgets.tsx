import React from "react";
import { FlexWidget, TextWidget } from "react-native-android-widget";
import type { WidgetData } from "../lib/logic";
import { palettes } from "../lib/theme";

export type { WidgetData };

type Hex = `#${string}`;
type Palette = { [K in "bg" | "surface" | "ink" | "muted" | "line" | "action" | "actionInk" | "critical" | "sunk"]: Hex } & { pillar: Record<string, Hex> };
const light = palettes.light as unknown as Palette;
const dark = palettes.dark as unknown as Palette;
const FONT = "Figtree_500Medium";

export type WidgetName = "Capture" | "Today" | "Mic";
/** Which widget on the home screen, so a capture's answer comes back to the one that was tapped. */
export interface Place { name: WidgetName; id: number; lang: string; height?: number }

/** A capture made from the widget: shown in place of the widget for a few seconds. */
export interface Flash {
  state: "sending" | "reply" | "queued" | "failed";
  said: string | null;
  reply: string | null;
  /** The one thing Magnus filed, for the Edit button. */
  itemId?: string | null;
}

/** Capture without opening LifeOS: QuickCaptureActivity (plugins/quick-capture) shows a small sheet or the camera. */
export function quickUri(mode: "voice" | "text" | "photo", at: Place): string {
  return `lifeosquick://capture?mode=${mode}&w=${at.name}&id=${at.id}&lang=${encodeURIComponent(at.lang)}`;
}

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

/**
 * What the widget shows while a capture goes out and when Magnus answers. Edit opens what he filed (or Chat,
 * where every card has Edit, Move and Undo); tapping the rest opens Chat.
 */
function FlashBody({ f, p, lines, padding = 14 }: { f: Flash; p: Palette; lines: number; padding?: number }) {
  const head = f.state === "sending" ? "Sending to Magnus…" : f.state === "queued" ? "Saved on the phone" : f.state === "failed" ? "Didn't go through" : "Magnus";
  const body = f.state === "sending" ? f.said ?? "" : f.reply ?? "";
  const edit = f.state === "sending" ? null : f.itemId ? `lifeos://item/${f.itemId}` : "lifeos://chat";
  return (
    <FlexWidget
      clickAction="OPEN_URI" clickActionData={{ uri: "lifeos://chat" }}
      style={{ height: "match_parent", width: "match_parent", padding, backgroundColor: p.surface, borderRadius: 22, flexDirection: "row", alignItems: "center", flexGap: 8 }}
    >
      <FlexWidget style={{ flex: 1, height: "match_parent", flexDirection: "column", justifyContent: "center", flexGap: 2 }}>
        <TextWidget text={head} maxLines={1} style={{ fontSize: 11, color: f.state === "failed" ? p.critical : p.action, fontFamily: FONT, letterSpacing: 0.06 }} />
        <TextWidget text={body} maxLines={Math.max(1, lines)} truncate="END" style={{ fontSize: 14, color: f.state === "sending" ? p.muted : p.ink, fontFamily: FONT }} />
      </FlexWidget>
      {edit ? (
        <FlexWidget clickAction="OPEN_URI" clickActionData={{ uri: edit }}
          style={{ backgroundColor: p.sunk, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 6 }}>
          <TextWidget text="Edit" style={{ fontSize: 13, color: p.ink, fontFamily: FONT }} />
        </FlexWidget>
      ) : null}
    </FlexWidget>
  );
}

/** Lines of text that fit a widget this tall (dp). */
const linesFor = (height: number | undefined, fallback: number) => (height ? Math.max(1, Math.floor((height - 34) / 19)) : fallback);

function CaptureBody({ at, p, flash }: { at: Place; p: Palette; flash?: Flash | null }) {
  if (flash) return <FlashBody f={flash} p={p} lines={linesFor(at.height, 1)} padding={10} />;
  return (
    <FlexWidget style={{ height: "match_parent", width: "match_parent", flexDirection: "row", flexGap: 8, padding: 8, backgroundColor: p.surface, borderRadius: 22 }}>
      <FlexWidget
        clickAction="OPEN_URI" clickActionData={{ uri: quickUri("text", at) }}
        style={{ height: "match_parent", flex: 3, justifyContent: "center", paddingHorizontal: 14, backgroundColor: p.sunk, borderRadius: 14 }}
      >
        <TextWidget text="Tell Magnus…" style={{ fontSize: 14, color: p.muted, fontFamily: FONT }} />
      </FlexWidget>
      <Chip label="🎙" uri={quickUri("voice", at)} p={p} />
      <Chip label="📷" uri={quickUri("photo", at)} p={p} />
    </FlexWidget>
  );
}

export function CaptureWidget(at: Place, flash?: Flash | null) {
  return { light: <CaptureBody at={at} p={light} flash={flash} />, dark: <CaptureBody at={at} p={dark} flash={flash} /> };
}

function MicBody({ at, p, flash }: { at: Place; p: Palette; flash?: Flash | null }) {
  if (flash) return <FlashBody f={flash} p={p} lines={linesFor(at.height, 2)} padding={12} />;
  return (
    <FlexWidget
      clickAction="OPEN_URI" clickActionData={{ uri: quickUri("voice", at) }}
      style={{ height: "match_parent", width: "match_parent", flexDirection: "row", alignItems: "center", justifyContent: "center", flexGap: 10, padding: 8, backgroundColor: p.surface, borderRadius: 22 }}
    >
      <FlexWidget style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.action, justifyContent: "center", alignItems: "center" }}>
        <TextWidget text="🎙" style={{ fontSize: 16, color: p.actionInk, fontFamily: FONT }} />
      </FlexWidget>
      <TextWidget text="Talk to Magnus" maxLines={1} truncate="END" style={{ fontSize: 14, color: p.ink, fontFamily: FONT }} />
    </FlexWidget>
  );
}

export function MicWidget(at: Place, flash?: Flash | null) {
  return { light: <MicBody at={at} p={light} flash={flash} />, dark: <MicBody at={at} p={dark} flash={flash} /> };
}

function TodayBody({ d, at, p, flash }: { d: WidgetData | null; at: Place; p: Palette; flash?: Flash | null }) {
  if (flash) return <FlashBody f={flash} p={p} lines={linesFor(at.height, 4)} />;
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
        <FlexWidget clickAction="OPEN_URI" clickActionData={{ uri: quickUri("voice", at) }}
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

export function TodayWidget(d: WidgetData | null, at: Place, flash?: Flash | null) {
  return { light: <TodayBody d={d} at={at} p={light} flash={flash} />, dark: <TodayBody d={d} at={at} p={dark} flash={flash} /> };
}
