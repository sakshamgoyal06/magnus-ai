import * as Haptics from "expo-haptics";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { measureText, move, niceDay, type PMilestone, type PStep, type PTrack, type StripDay } from "../lib/path";
import { newId } from "../lib/sync";
import { font, tabular, useTheme, type Pillar } from "../lib/theme";
import { Icon } from "./Icon";
import { Body, Button, Field, H3, IconButton, Label, Muted, Row } from "./ui";

/** The last two weeks: solid for a step, half for the small one, a ring for a missed day, a speck for days off. */
export function DayStrip({ strip, pillar }: { strip: StripDay[]; pillar: Pillar }) {
  const t = useTheme();
  const did = strip.filter((s) => s === "step" || s === "small").length;
  return (
    <Row gap={0} style={{ justifyContent: "space-between" }} >
      <View accessible accessibilityLabel={`The last two weeks: ${did} days done, ${strip.filter((s) => s === "missed").length} missed`} style={{ flex: 1, flexDirection: "row", justifyContent: "space-between", alignItems: "center", height: 20 }}>
        {strip.map((s, i) => {
          const c = t.pillar[pillar];
          if (s === "off") return <View key={i} style={{ width: 14, alignItems: "center" }}><View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: t.line }} /></View>;
          return (
            <View key={i} style={{ width: 14, height: 14, borderRadius: 7, overflow: "hidden", justifyContent: "flex-end", borderWidth: s === "step" ? 0 : 2, borderColor: s === "missed" ? t.muted : s === "ahead" ? t.ink : c, backgroundColor: s === "step" ? c : "transparent" }}>
              {s === "small" ? <View style={{ height: 5, backgroundColor: c }} /> : null}
            </View>
          );
        })}
      </View>
    </Row>
  );
}

/** Minus, the number, plus. */
function Stepper({ value, label, onChange, steps }: { value: number; label: (n: number) => string; onChange: (n: number) => void; steps: number[] }) {
  const t = useTheme();
  const at = steps.findIndex((s) => s >= value);
  const down = [...steps].reverse().find((s) => s < value);
  const up = steps.find((s) => s > value);
  return (
    <Row gap={0} style={{ backgroundColor: t.raised, borderRadius: 12 }}>
      <IconButton icon="minus" size={16} label={`Less than ${label(value)}`} disabled={down === undefined} onPress={() => onChange(down!)} />
      <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.ink, minWidth: 58, textAlign: "center", ...tabular }}>{label(value)}</Text>
      <IconButton icon="plus" size={16} label={`More than ${label(value)}`} disabled={at < 0 || up === undefined} onPress={() => onChange(up!)} />
    </Row>
  );
}
const MINUTES = [2, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120, 180, 240];
const TIMES = [...Array.from({ length: 30 }, (_, i) => i + 1), 35, 40, 50, 60, 80, 100, 150, 200];

/** Steps in order. Closed they read as a list; tap one to change its words, length, number of goes or place. */
export function StepsEditor({ steps, onChange, pillar, fresh }: { steps: PStep[]; onChange: (s: PStep[]) => void; pillar: Pillar; /** Say which one is first, before anything is done. */ fresh?: boolean }) {
  const t = useTheme();
  const [open, setOpen] = useState<string | null>(null);
  const set = (id: string, patch: Partial<PStep>) => onChange(steps.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const add = () => { const s = { id: newId().slice(0, 8), title: "", minutes: 25, times: 1 }; onChange([...steps, s]); setOpen(s.id); };
  return (
    <View style={{ gap: 2 }}>
      {steps.map((s, i) => {
        const done = (s.done ?? 0) >= s.times;
        const editing = open === s.id && !done;
        return (
          <View key={s.id} style={{ borderTopWidth: i ? 1 : 0, borderColor: t.line, paddingVertical: 10, gap: 10 }}>
            <Pressable disabled={done} onPress={() => setOpen(editing ? null : s.id)} accessibilityRole="button" accessibilityLabel={`${s.title || "New step"}. Tap to change it`}>
              <Row gap={12} style={{ alignItems: "flex-start", minHeight: 36 }}>
                <StepMark n={i + 1} done={done} pillar={pillar} first={fresh && i === 0} />
                <View style={{ flex: 1 }}>
                  <Body color={done ? t.muted : undefined}>{s.title || "New step"}</Body>
                  <Muted>{[`${s.minutes} min`, s.times > 1 ? (s.done ? `${s.done} of ${s.times} done` : `${s.times} times`) : null].filter(Boolean).join(" · ")}</Muted>
                </View>
                {editing ? <Icon name="caret-up" size={16} color={t.muted} style={{ marginTop: 4 }} /> : null}
              </Row>
            </Pressable>
            {editing ? (
              <View style={{ gap: 10 }}>
                <Field value={s.title} onChangeText={(title) => set(s.id, { title })} placeholder="Start with a verb: Write, Call, Draw" multiline autoFocus={!s.title} />
                <Row gap={8} style={{ flexWrap: "wrap" }}>
                  <Stepper value={s.minutes} steps={MINUTES} label={(n) => `${n} min`} onChange={(minutes) => set(s.id, { minutes })} />
                  <Stepper value={s.times} steps={TIMES.filter((n) => n >= Math.max(1, s.done ?? 0))} label={(n) => (n === 1 ? "once" : `${n} times`)} onChange={(times) => set(s.id, { times })} />
                </Row>
                <Row gap={0}>
                  <IconButton icon="arrow-up" label="Move it earlier" size={18} disabled={i === 0} onPress={() => onChange(move(steps, i, -1))} />
                  <IconButton icon="arrow-down" label="Move it later" size={18} disabled={i === steps.length - 1} onPress={() => onChange(move(steps, i, 1))} />
                  <View style={{ flex: 1 }} />
                  {s.done ? null : <Button small kind="ghost" icon="trash" title="Remove" onPress={() => onChange(steps.filter((x) => x.id !== s.id))} />}
                </Row>
              </View>
            ) : null}
          </View>
        );
      })}
      <Button small kind="secondary" icon="plus" title="Add a step" onPress={add} style={{ alignSelf: "flex-start", marginTop: 6 }} />
    </View>
  );
}

function StepMark({ n, done, pillar, first }: { n: number; done?: boolean; pillar: Pillar; first?: boolean }) {
  const t = useTheme();
  const c = t.pillar[pillar];
  return (
    <View style={{ width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: done ? c : first ? t.dye[pillar] : "transparent", borderWidth: done || first ? 0 : 2, borderColor: t.line }}>
      {done ? <Icon name="check" size={14} color={t.bg} /> : <Text style={{ fontFamily: font.bodySemi, fontSize: 13, color: first ? t.onDye : t.muted, ...tabular }}>{n}</Text>}
    </View>
  );
}

/**
 * The way there: one line from now to the goal with a stop for each milestone. Reached stops are solid, the
 * next one is ringed in the pillar's dye and can hold its steps, the last carries a flag.
 */
export function WayThere({ milestones, pillar, today, currentId, onPress, children, tracks }: {
  tracks?: PTrack[]; milestones: PMilestone[]; pillar: Pillar; today: string; currentId?: string | null; onPress?: (m: PMilestone) => void; children?: React.ReactNode;
}) {
  const t = useTheme();
  const c = t.pillar[pillar];
  return (
    <View>
      {milestones.map((m, i) => {
        const now = m.id === (currentId ?? milestones[0]?.id);
        const last = i === milestones.length - 1;
        const reached = !!m.reached_on;
        return (
          <View key={m.id} style={{ flexDirection: "row", gap: 14 }}>
            <View style={{ width: 28, alignItems: "center" }}>
              <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: reached ? c : "transparent", borderWidth: reached ? 0 : 2.5, borderColor: now ? c : t.line }}>
                {reached ? <Icon name="check" size={15} color={t.bg} /> : last ? <Icon name="flag" size={14} color={now ? c : t.muted} /> : now ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c }} /> : null}
              </View>
              {last ? null : <View style={{ flex: 1, width: 2.5, backgroundColor: reached ? c : t.line, minHeight: 18 }} />}
            </View>
            <View style={{ flex: 1, paddingBottom: last ? 0 : 20, gap: 8 }}>
              <Pressable disabled={!onPress} onPress={() => onPress?.(m)} accessibilityRole={onPress ? "button" : undefined} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
                <Row gap={8} style={{ alignItems: "flex-start" }}>
                  <View style={{ flex: 1 }}>
                    <H3 color={reached || now ? undefined : t.muted}>{m.title}</H3>
                    {!reached && measureText(m, tracks) ? <Body>{cap(measureText(m, tracks)!)}</Body> : null}
                    <Muted>{reached ? `Reached ${niceDay(m.reached_on!, today)}` : [m.side ? "Alongside the others" : null, `By ${niceDay(m.due, today)}`, m.measure ? null : m.proof].filter(Boolean).join(" · ")}</Muted>
                  </View>
                </Row>
              </Pressable>
              {now ? children : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

const HOLD_MS = 1100;
/** Press and hold to commit. A promise shouldn't be one stray tap; a screen reader gets an ordinary button. */
export function HoldButton({ title, holding, onDone, pillar, busy, disabled, style }: { title: string; holding: string; onDone: () => void; pillar: Pillar; busy?: boolean; disabled?: boolean; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const p = useSharedValue(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [down, setDown] = useState(false);
  const [width, setWidth] = useState(0);
  const label = (color: string) => (
    <Row gap={10}><Icon name="lock" size={20} color={color} /><Text style={{ fontFamily: font.bodySemi, fontSize: 18, color }}>{busy ? "Locking in…" : down ? holding : title}</Text></Row>
  );
  const fill = useAnimatedStyle(() => ({ width: `${p.value * 100}%` }));
  const stop = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; setDown(false); };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => { if (!busy && !down) p.value = withTiming(0, { duration: 200 }); }, [busy, down, p]);
  return (
    <Pressable disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={title} accessibilityActions={[{ name: "activate" }]} onAccessibilityAction={onDone}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      onPressIn={() => {
        setDown(true);
        void Haptics.selectionAsync();
        p.value = withTiming(1, { duration: HOLD_MS, easing: Easing.linear });
        timer.current = setTimeout(() => { timer.current = null; void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); onDone(); }, HOLD_MS);
      }}
      onPressOut={stop}
      style={[{ minHeight: 60, borderRadius: 18, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: t.raised, opacity: disabled ? 0.45 : 1 }, style]}>
      {label(t.ink)}
      {/* The same words again in the dye's own ink, uncovered as the dye fills, so they stay readable on both. */}
      <Animated.View pointerEvents="none" style={[{ position: "absolute", left: 0, top: 0, bottom: 0, overflow: "hidden", backgroundColor: t.dye[pillar] }, fill]}>
        <View style={{ width, flex: 1, alignItems: "center", justifyContent: "center" }}>{label(t.onDye)}</View>
      </Animated.View>
    </Pressable>
  );
}

/** A label and its words, for the promise. */
export function Term({ label, children }: { label: string; children: React.ReactNode }) {
  return <View style={{ gap: 1 }}><Label>{label}</Label><Body>{children}</Body></View>;
}
