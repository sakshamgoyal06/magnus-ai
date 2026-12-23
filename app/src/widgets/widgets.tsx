import React from "react";
import { FlexWidget, SvgWidget, TextWidget } from "react-native-android-widget";
import { catchUpCount, WIDGET_EVENING, type WidgetData } from "../lib/logic";
import { GLYPHS, type IconName } from "../lib/icons/glyphs";
import { palettes } from "../lib/theme";

export type { WidgetData };

type Hex = `#${string}`;
type Palette = { [K in "bg" | "surface" | "ink" | "muted" | "line" | "action" | "actionInk" | "critical" | "sunk" | "raised" | "onDye"]: Hex } & { pillar: Record<string, Hex>; dye: Record<string, Hex> };
const light = palettes.light as unknown as Palette;
const dark = palettes.dark as unknown as Palette;
const FONT = "LifeOS_Medium";

/** The app's own icons, drawn from the same paths. */
const Glyph = ({ name, size, color }: { name: IconName; size: number; color: string }) => (
  <SvgWidget svg={`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><path fill-rule="evenodd" fill="${color}" d="${GLYPHS[name]}"/></svg>`} style={{ width: size, height: size }} />
);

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

function Chip({ icon, uri, p, primary }: { icon: IconName; primary?: boolean; uri: string; p: Palette }) {
  return (
    <FlexWidget
      clickAction="OPEN_URI" clickActionData={{ uri }}
      style={{ height: "match_parent", flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: primary ? p.action : p.sunk, borderRadius: 14 }}
    >
      <Glyph name={icon} size={22} color={primary ? p.actionInk : p.ink} />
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
        <TextWidget text={head} maxLines={1} style={{ fontSize: 13, color: f.state === "failed" ? p.critical : p.muted, fontFamily: FONT }} />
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
      <Chip primary icon="microphone" uri={quickUri("voice", at)} p={p} />
      <Chip icon="camera" uri={quickUri("photo", at)} p={p} />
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
        <Glyph name="microphone" size={20} color={p.actionInk} />
      </FlexWidget>
      <TextWidget text="Talk to Magnus" maxLines={1} truncate="END" style={{ fontSize: 14, color: p.ink, fontFamily: FONT }} />
    </FlexWidget>
  );
}

export function MicWidget(at: Place, flash?: Flash | null) {
  return { light: <MicBody at={at} p={light} flash={flash} />, dark: <MicBody at={at} p={dark} flash={flash} /> };
}

function Button({ label, icon, uri, action, data, p, primary }: { label?: string; icon?: IconName; uri?: string; action?: string; data?: Record<string, unknown>; p: Palette; primary?: boolean }) {
  return (
    <FlexWidget
      clickAction={uri ? "OPEN_URI" : action} clickActionData={uri ? { uri } : data}
      style={{ backgroundColor: primary ? p.action : p.sunk, borderRadius: 12, paddingHorizontal: 12, height: 34, flexDirection: "row", alignItems: "center", flexGap: 6 }}
    >
      {icon ? <Glyph name={icon} size={16} color={primary ? p.actionInk : p.ink} /> : null}
      {label ? <TextWidget text={label} maxLines={1} style={{ fontSize: 14, color: primary ? p.actionInk : p.ink, fontFamily: FONT }} /> : null}
    </FlexWidget>
  );
}

/**
 * One thing: the What now pick with its reason and first step, Do it / Not now, how much is waiting in
 * Catch up, and from 8 pm a Close the day button. Taller widgets also get the next event and what's due.
 */
function TodayBody({ d, at, p, flash, now = new Date() }: { d: WidgetData | null; at: Place; p: Palette; flash?: Flash | null; now?: Date }) {
  if (flash) return <FlashBody f={flash} p={p} lines={linesFor(at.height, 4)} />;
  const next = d?.next ?? null;
  const evening = now.getHours() >= WIDGET_EVENING;
  const catchUp = catchUpCount(d);
  const why = next && next.why !== "focus" ? next.why : next ? "Your focus today" : null;
  // Rows that fit under the header, title and buttons (about 19dp each); the 4x2 default fits two.
  let room = linesFor(at.height, 4) - 3;
  const showWhy = !!why && room-- > 0;
  const showStep = !!next?.firstStep && room-- > 0;
  const showEvent = !!d?.event && room-- > 0;
  const dues = (d?.due ?? []).filter((x) => x.title !== next?.title).slice(0, Math.max(0, room));
  const doUri = next?.itemId
    ? `lifeos://start?itemId=${encodeURIComponent(next.itemId)}${next.logId ? `&logId=${encodeURIComponent(next.logId)}` : ""}`
    : "lifeos://what-now";
  return (
    <FlexWidget
      clickAction="OPEN_URI" clickActionData={{ uri: "lifeos://what-now" }}
      style={{ height: "match_parent", width: "match_parent", padding: 14, backgroundColor: p.surface, borderRadius: 22, flexDirection: "column", flexGap: 4 }}
    >
      <FlexWidget style={{ flexDirection: "row", alignItems: "center", width: "match_parent" }}>
        <TextWidget text="One thing" style={{ fontSize: 13, color: p.muted, fontFamily: FONT }} />
        <FlexWidget style={{ flex: 1 }} />
        {catchUp ? (
          <FlexWidget clickAction="OPEN_URI" clickActionData={{ uri: "lifeos://catch-up" }}>
            <TextWidget text={`${catchUp} to catch up`} style={{ fontSize: 13, color: p.ink, fontFamily: FONT }} />
          </FlexWidget>
        ) : null}
      </FlexWidget>
      <FlexWidget style={{ flexDirection: "row", alignItems: "center", flexGap: 8, width: "match_parent" }}>
        {next?.pillar ? (
          <FlexWidget style={{ width: 28, height: 28, borderRadius: 9, backgroundColor: p.dye[next.pillar] ?? p.sunk, justifyContent: "center", alignItems: "center" }}>
            <Glyph name={next.pillar as IconName} size={18} color={p.onDye} />
          </FlexWidget>
        ) : null}
        <TextWidget text={next?.title ?? (evening ? "Nothing pressing. Close the day?" : "Nothing pressing right now")} maxLines={1} truncate="END"
          style={{ fontSize: 16, color: p.ink, fontFamily: FONT }} />
      </FlexWidget>
      {showWhy ? <TextWidget text={why!} maxLines={1} truncate="END" style={{ fontSize: 13, color: p.muted, fontFamily: FONT }} /> : null}
      {showStep ? <TextWidget text={`First: ${next!.firstStep}`} maxLines={1} truncate="END" style={{ fontSize: 13, color: p.ink, fontFamily: FONT }} /> : null}
      {showEvent ? (
        <TextWidget text={`${d!.event!.when}  ${d!.event!.title}`} maxLines={1} truncate="END" style={{ fontSize: 13, color: p.ink, fontFamily: FONT }} />
      ) : null}
      {dues.map((x, i) => (
        <TextWidget key={i} text={`${x.when ? x.when + "  " : ""}${x.title}`} maxLines={1} truncate="END"
          style={{ fontSize: 13, color: p.muted, fontFamily: FONT }} />
      ))}
      <FlexWidget style={{ flex: 1 }} />
      <FlexWidget style={{ flexDirection: "row", flexGap: 8, width: "match_parent" }}>
        {evening ? <Button icon="moon-stars" label="Close the day" uri="lifeos://close-day" p={p} primary /> : null}
        {next ? <Button icon="play" label="Do it" uri={doUri} p={p} primary={!evening} /> : null}
        {next && !evening ? (
          <Button label="Not now" action="NOT_NOW" data={{ logId: next.logId ?? null, itemId: next.itemId ?? null }} p={p} />
        ) : null}
        <Button icon="microphone" uri={quickUri("voice", at)} p={p} />
      </FlexWidget>
    </FlexWidget>
  );
}

export function TodayWidget(d: WidgetData | null, at: Place, flash?: Flash | null) {
  return { light: <TodayBody d={d} at={at} p={light} flash={flash} />, dark: <TodayBody d={d} at={at} p={dark} flash={flash} /> };
}
