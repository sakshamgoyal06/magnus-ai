import { router } from "expo-router";
import React, { useRef, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { ApiError } from "../lib/api";
import { emit } from "../lib/bus";
import { invite, lengthText, rowLine, type DayPlan, type PlanChange, type PlanRow, type PlanUndo } from "../lib/plan";
import { planApi } from "../lib/planApi";
import { font, tabular, useTheme } from "../lib/theme";
import { Icon, type IconName } from "./Icon";
import { TIME_COLUMN } from "./ItemRow";
import { Button, Mono, Muted, Row } from "./ui";

export const planIcon = (r: Pick<PlanRow, "kind" | "title" | "pillar">): IconName =>
  r.kind === "work" ? "briefcase" : r.kind === "event" ? "calendar-dots" : r.kind === "meal" ? (/breakfast/i.test(r.title) ? "coffee" : "bowl-steam")
    : r.pillar ?? (r.kind === "routine" ? "repeat" : "check-circle");

/** One thing on the day's clock. Yours are bold with a coloured edge; meals, work and events stay quiet. */
export function PlanLine({ rows, i, end, live }: { rows: PlanRow[]; i: number; end: string; /** While it's being dragged: where it would land. */ live?: string | null }) {
  const t = useTheme();
  const r = rows[i]!;
  const mine = !!r.key;
  const line = rowLine(rows, i, end);
  const edge = r.pillar ? t.pillar[r.pillar] : mine ? t.tone.time.fg : t.tone.time.edge;
  return (
    <Row gap={10} style={{ minHeight: mine ? 52 : 38, paddingVertical: 4 }}>
      <Mono style={{ width: TIME_COLUMN }} color={live ? t.ink : undefined}>{live ?? r.from}</Mono>
      <View style={{ width: 4, alignSelf: "stretch", borderRadius: 2, backgroundColor: edge, opacity: mine ? 1 : 0.7 }} />
      <Icon name={planIcon(r)} size={mine ? 20 : 18} color={r.clash ? t.critical : r.pillar ? t.pillar[r.pillar] : t.muted} />
      <View style={{ flex: 1 }}>
        {mine || r.kind === "event" ? <Text numberOfLines={2} style={{ fontFamily: mine ? font.bodySemi : font.bodyMedium, fontSize: 16, lineHeight: 22, color: t.ink }}>{r.title}</Text>
          : <Muted>{r.kind === "work" ? `${r.title} till ${r.to}` : r.title}</Muted>}
        {line ? <Muted color={r.clash ? t.critical : undefined} numberOfLines={1}>{line}</Muted> : null}
      </View>
      {mine ? <Mono>{lengthText(r)}</Mono> : r.kind === "event" ? <Mono>till {r.to}</Mono> : null}
    </Row>
  );
}

/** The one line that matters: it fits, or what to do so it does. Teal when it fits, coral when it doesn't. */
export function Verdict({ title, line, over, icon, children }: { title: string; line?: string | null; over: boolean; icon?: IconName; children?: React.ReactNode }) {
  const t = useTheme();
  const c = over ? { bg: t.tone.alert.bg, fg: t.ink, mark: t.tone.alert.fg, edge: t.tone.alert.edge } : { bg: t.tone.time.dye, fg: t.tone.time.onDye, mark: t.tone.time.onDye, edge: t.tone.time.dye };
  return (
    <View accessibilityLiveRegion="polite" style={{ backgroundColor: c.bg, borderColor: c.edge, borderWidth: 1, borderRadius: 18, padding: 16, gap: 6 }}>
      <Row gap={10}>
        <Icon name={icon ?? (over ? "warning-circle" : "check-circle")} size={24} color={c.mark} />
        <Text style={{ flex: 1, fontFamily: font.headingBold, fontSize: 20, lineHeight: 26, letterSpacing: -0.3, color: c.fg, ...tabular }}>{title}</Text>
      </Row>
      {line ? <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 21, color: c.fg, ...tabular }}>{line}</Text> : null}
      {children}
    </View>
  );
}

/** The day isn't planned yet: how much is on it, and one button. */
export function PlanInvite({ plan, name, button }: { plan: DayPlan; name: string; button: string }) {
  const t = useTheme();
  const { dye, onDye } = t.tone.time;
  const { title, line } = invite(plan);
  return (
    <View style={{ backgroundColor: dye, borderRadius: 18, padding: 16, gap: 4 }}>
      <Row gap={8}><Icon name="calendar-dots" size={20} color={onDye} /><Text style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 15, color: onDye }}>{name} isn't planned yet</Text></Row>
      <Text style={{ fontFamily: font.headingBold, fontSize: 22, lineHeight: 28, letterSpacing: -0.3, color: onDye, marginTop: 4, ...tabular }}>{title}</Text>
      <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 21, color: onDye, ...tabular }}>{line}</Text>
      <Pressable onPress={() => openPlan(plan.day)} accessibilityRole="button" accessibilityLabel={button}
        style={({ pressed }) => ({ marginTop: 10, minHeight: 48, borderRadius: 14, backgroundColor: onDye, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.8 : 1 })}>
        <Text style={{ fontFamily: font.bodySemi, fontSize: 16, color: dye }}>{button}</Text>
      </Pressable>
    </View>
  );
}
export const openPlan = (day: string) => router.push({ pathname: "/plan", params: { day } });

/** Changing a day's plan: one at a time, with the last one a tap from being undone. */
export function usePlanChanges(day: string, show: (p: DayPlan) => void) {
  const [busy, setBusy] = useState(false);
  // Two quick taps land before the screen redraws, so the guard can't wait for it.
  const running = useRef(false);
  const [last, setLast] = useState<{ did: string; undo: PlanUndo | null } | null>(null);
  async function run(fn: () => Promise<{ view: DayPlan; undo?: PlanUndo | null; did?: string | null; note?: string | null }>, failed: string): Promise<boolean> {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    try {
      const r = await fn();
      show(r.view);
      const text = [r.did, r.note].filter(Boolean).join(" ");
      setLast(text ? { did: text, undo: r.undo ?? null } : null);
      return true;
    } catch (e) {
      // Changed since, here or on another phone: that Undo is gone, and the screen catches up.
      if (e instanceof ApiError && e.status === 409) { setLast(null); emit("today", "rhythm"); }
      Alert.alert(failed, e instanceof Error ? e.message : String(e)); return false; }
    finally { running.current = false; setBusy(false); }
  }
  return {
    busy, last, dismiss: () => setLast(null),
    change: (...changes: PlanChange[]) => run(() => planApi.change(day, changes), "Couldn't change the plan"),
    say: (text: string) => run(() => planApi.say(day, text), "Couldn't change the plan"),
    undo: () => (last?.undo ? run(() => planApi.undo(day, last.undo!), "Couldn't undo") : Promise.resolve(false)),
    /** Ticked from the plan. */
    after: () => emit("today", "rhythm"),
  };
}

/** What just changed, with Undo. */
export function DidStrip({ last, busy, onUndo }: { last: { did: string; undo: PlanUndo | null } | null; busy: boolean; onUndo: () => void }) {
  const t = useTheme();
  if (!last) return null;
  return (
    <Row gap={10} style={{ backgroundColor: t.raised, borderRadius: 14, paddingLeft: 14, paddingRight: 6, minHeight: 48, paddingVertical: 5 }}>
      <Text accessibilityLiveRegion="polite" style={{ flex: 1, fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 20, color: t.ink }}>{last.did}</Text>
      {last.undo ? <Button small kind="secondary" icon="arrow-counter-clockwise" title="Undo" busy={busy} onPress={onUndo} /> : null}
    </Row>
  );
}
