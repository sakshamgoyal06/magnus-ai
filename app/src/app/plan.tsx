import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import React, { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Animated, Pressable, TextInput, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DidStrip, planIcon, PlanLine, usePlanChanges, Verdict } from "../components/DayPlan";
import { Icon } from "../components/Icon";
import { BackBar, Body, Button, Chip, Empty, H1, IconButton, Label, Muted, NavRow, Panel, Row, Screen, Segments, Sheet } from "../components/ui";
import { markDone } from "../lib/actions";
import { useDictation } from "../lib/dictation";
import { useNow } from "../lib/hooks";
import { addDaysYmd, atTime, hhmm, ymd } from "../lib/logic";
import { pickDate, pickTime } from "../lib/pickTime";
import { dayTitle, dropIndex, dropTime, LENGTHS, lengthText, type DayPlan, type PlanRow } from "../lib/plan";
import { usePlan } from "../lib/planApi";
import { span } from "../lib/rhythm";
import { rhythmApi } from "../lib/rhythmApi";
import { font, useTheme } from "../lib/theme";

const dateOf = (day: string) => { const [y, m, d] = day.split("-").map(Number); return new Date(y!, m! - 1, d!); };

/**
 * Plan a day: Magnus has it laid out already, with one line saying whether it fits. Hold a thing to move it,
 * tap it for its time, length or another day, or say the change. Lock it in and Today follows it.
 */
export default function PlanScreen() {
  const now = useNow(60_000);
  const today = ymd(now);
  const tomorrow = addDaysYmd(today, 1);
  const params = useLocalSearchParams<{ day?: string }>();
  const [picked, setPicked] = useState(params.day && params.day >= today ? params.day : today);
  const day = picked < today ? today : picked;
  const slot = day === today ? "today" : day === tomorrow ? "tomorrow" : "other";
  async function other() {
    const d = await pickDate(dateOf(slot === "other" ? day : addDaysYmd(today, 2)));
    if (d) setPicked(ymd(d) < today ? today : ymd(d));
  }
  const tabs = (
    <Segments value={slot} onChange={(k) => (k === "other" ? void other() : setPicked(k === "today" ? today : tomorrow))} options={[
      { key: "today", label: "Today" }, { key: "tomorrow", label: "Tomorrow" },
      { key: "other", label: slot === "other" ? dateOf(day).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) : "Pick a day" },
    ]} />
  );
  return <PlanDay key={day} day={day} slot={slot} today={today} now={now} tabs={tabs} />;
}

function PlanDay({ day, slot, today, now, tabs }: { day: string; slot: "today" | "tomorrow" | "other"; today: string; now: Date; tabs: React.ReactNode }) {
  const { data: plan, setData, offline, error, refresh } = usePlan(day, slot);
  const c = usePlanChanges(day, setData);
  const [open, setOpen] = useState<PlanRow | null>(null);
  const [choosing, setChoosing] = useState(false);
  const name = dayTitle(day, today);
  const over = plan?.level === "over";
  const top = <><H1>Plan the day</H1>{tabs}</>;

  if (!plan) {
    return (
      <Screen header={<BackBar />}>
        {top}
        {offline || error ? <Empty icon="calendar-dots" title={offline ? "You're offline" : "Couldn't load the plan"} line={offline ? "Magnus needs a connection to lay the day out." : error ?? undefined} action={<Button small kind="secondary" title="Try again" onPress={() => void refresh()} />} />
          : <ActivityIndicator style={{ marginTop: 40 }} />}
      </Screen>
    );
  }
  const mine = plan.rows.filter((r) => r.key);
  const empty = !mine.length && !plan.out.length;
  const finish = async () => { if (await c.change({ op: "lock" })) { void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); router.back(); } };

  return (
    <Screen header={<BackBar />} footer={(
      <Foot>
        <DidStrip last={c.last} busy={c.busy} onUndo={() => void c.undo()} />
        <SayBar busy={c.busy} onSay={c.say} />
        {!empty && !plan.locked ? <Button title={`Lock in ${slot === "today" ? "today" : name}`} kind={over ? "secondary" : "primary"} busy={c.busy} onPress={() => void finish()} /> : null}
      </Foot>
    )}>
      {top}
      {offline ? <Muted>Offline. This is the last saved plan.</Muted> : null}
      {plan.late ? (
        <Verdict over title={plan.late.headline} line={plan.late.line}>
          <Button small title="Replan the rest" busy={c.busy} style={{ alignSelf: "flex-start", marginTop: 6 }} onPress={() => void c.change(...(plan.cuts.length ? [{ op: "fit" } as const] : []), { op: "lock" })} />
        </Verdict>
      ) : empty ? null : (
        <Verdict over={over} title={plan.headline} line={plan.line}>
          {over ? (
            <Row gap={8} style={{ marginTop: 6 }}>
              {plan.cuts.length ? <Button small title="Make it fit" busy={c.busy} onPress={() => void c.change({ op: "fit" })} /> : null}
              <Button small kind="secondary" title="I'll choose" style={{ flexGrow: 1 }} onPress={() => setChoosing(true)} />
            </Row>
          ) : null}
        </Verdict>
      )}

      <Panel tone="time" icon="calendar-dots" title={name} right={plan.locked ? "Locked in" : mine.length > 1 ? "Hold to move" : `${plan.wake} to ${plan.end}`}>
        {empty ? <Muted>{plan.count.done ? "Everything for this day is done." : "Nothing of yours on this day yet. Say what you want to do below, like “gym at 7” or “call the bank”."}</Muted> : null}
        {plan.rows.length ? <Timeline plan={plan} floor={slot === "today" && hhmm(now) > plan.wake ? hhmm(now) : plan.wake} busy={c.busy} onOpen={setOpen} onMove={(key, at) => void c.change({ op: "move", key, at })} /> : null}
      </Panel>

      {plan.out.length ? (
        <Panel tone="alert" icon="tray" title="No room for">
          <View>{plan.out.map((o) => (
            <NavRow key={o.key} icon={planIcon({ kind: o.key.startsWith("routine") ? "routine" : "item", title: o.title, pillar: o.pillar })} pillar={o.pillar} label={o.title} line={lengthText(o)}
              onPress={() => setOpen({ ...o, kind: o.key.startsWith("routine") ? "routine" : "item", id: o.key.split(":")[1]!, from: "", to: "", place: null, fixed: false, pinned: false, clash: false })} />
          ))}</View>
        </Panel>
      ) : null}

      {plan.why.length || plan.better ? (
        <Panel icon="path" title="Why this order">
          {plan.better ? (
            <View style={{ gap: 8 }}>
              <Body>{plan.better}</Body>
              <Button small kind="secondary" icon="arrow-clockwise" title="Use Magnus's order" busy={c.busy} style={{ alignSelf: "flex-start" }} onPress={() => void c.change({ op: "reorder" })} />
            </View>
          ) : null}
          {plan.why.map((w) => <Body key={w}>{w}</Body>)}
        </Panel>
      ) : null}

      {open ? <ThingSheet row={open} day={day} today={today} onClose={() => setOpen(null)} change={c.change} after={c.after} /> : null}
      {choosing ? <ChooseSheet plan={plan} day={day} today={today} busy={c.busy} onClose={() => setChoosing(false)} change={c.change} /> : null}
    </Screen>
  );
}

function Foot({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 + insets.bottom, gap: 8 }}>{children}</View>;
}

/** The day in order. Hold one of your things and slide it: the line shows where it lands, the clock shows when. */
function Timeline({ plan, floor, busy, onOpen, onMove }: { plan: DayPlan; floor: string; busy: boolean; onOpen: (r: PlanRow) => void; onMove: (key: string, at: string) => void }) {
  const t = useTheme();
  const { rows } = plan;
  const id = (r: PlanRow) => r.key ?? `${r.kind}${r.id ?? r.title}${r.from}`;
  const spots = useRef(new Map<string, { y: number; h: number }>());
  const [drag, setDrag] = useState<{ key: string; to: number; at: string } | null>(null);
  // A long press that became a drag isn't a tap too.
  const dropped = useRef(0);
  const dy = useRef(new Animated.Value(0)).current;

  const landing = (r: PlanRow, move: number) => {
    const rest = rows.filter((x) => x !== r);
    const me = spots.current.get(id(r));
    const to = dropIndex(rest.map((x) => spots.current.get(id(x)) ?? { y: 0, h: 0 }), (me?.y ?? 0) + (me?.h ?? 0) / 2 + move);
    return { key: r.key!, to, at: dropTime(rest, to, r.minutes, floor) };
  };
  const gesture = (r: PlanRow) => Gesture.Pan().runOnJS(true).enabled(!busy).activateAfterLongPress(280)
    .onStart(() => { dy.setValue(0); setDrag({ key: r.key!, to: rows.indexOf(r), at: r.from }); void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); })
    .onUpdate((e) => {
      dy.setValue(e.translationY);
      const l = landing(r, e.translationY);
      setDrag((d) => (d && d.to === l.to && d.at === l.at ? d : l));
    })
    .onEnd((e, ok) => { const l = landing(r, e.translationY); if (ok && l.to !== rows.indexOf(r)) onMove(r.key!, l.at); })
    .onFinalize((_e, ok) => { if (ok) dropped.current = Date.now(); dy.setValue(0); setDrag(null); });

  const rest = drag ? rows.filter((r) => r.key !== drag.key) : rows;
  const mark = (r: PlanRow) => drag && drag.to !== rows.findIndex((x) => x.key === drag.key) && rest[drag.to] === r;
  const line = <View style={{ height: 3, borderRadius: 2, backgroundColor: t.tone.time.dye }} />;
  return (
    <View>
      {rows.map((r, i) => {
        const held = !!drag && drag.key === r.key;
        const body = (
          <Animated.View onLayout={(e) => spots.current.set(id(r), { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height })}
            style={held ? { transform: [{ translateY: dy }], zIndex: 2, elevation: 6, backgroundColor: t.raised, borderRadius: 12, marginHorizontal: -6, paddingHorizontal: 6 } : undefined}>
            {mark(r) ? <View style={{ position: "absolute", left: 0, right: 0, top: -2 }}>{line}</View> : null}
            <Pressable disabled={r.kind === "meal"} accessibilityRole={r.kind === "meal" ? undefined : "button"} accessibilityHint={r.key ? "Opens its time, length and day" : undefined}
              onPress={() => (Date.now() - dropped.current < 400 ? undefined : r.key ? onOpen(r) : r.kind === "work" ? router.push("/routines") : r.itemId ? router.push(`/item/${r.itemId}`) : undefined)}
              style={({ pressed }) => ({ opacity: pressed && !held ? 0.6 : 1 })}>
              <PlanLine rows={rows} i={i} end={plan.end} live={held ? drag.at : null} />
            </Pressable>
          </Animated.View>
        );
        return r.key ? <GestureDetector key={id(r)} gesture={gesture(r)}>{body}</GestureDetector> : React.cloneElement(body, { key: id(r) });
      })}
      {drag && drag.to === rest.length && rows[rows.length - 1]?.key !== drag.key ? line : null}
    </View>
  );
}

/** One thing: when, how long, or not this day. */
function ThingSheet({ row, day, today, onClose, change, after }: {
  row: PlanRow; day: string; today: string; onClose: () => void; change: ReturnType<typeof usePlanChanges>["change"]; after: () => void;
}) {
  const key = row.key!;
  const routine = row.kind === "routine";
  const next = addDaysYmd(day, 1);
  const act = (...x: Parameters<typeof change>) => { onClose(); void change(...x); };
  async function time() {
    const d = await pickTime(atTime(dateOf(day), row.from || "18:00"));
    if (d) act({ op: "move", key, at: hhmm(d) });
  }
  async function length() {
    const d = await pickDate(dateOf(next));
    if (d && ymd(d) >= today) act({ op: "day", key, to: ymd(d) });
  }
  async function done() {
    onClose();
    try { if (routine) await rhythmApi.log(row.id!, "done"); else await markDone({ id: row.id! }); }
    catch (e) { Alert.alert("Couldn't mark it done", e instanceof Error ? e.message : String(e)); }
    after();
  }
  return (
    <Sheet visible onClose={onClose} title={row.title}>
      <NavRow icon="timer" tone="time" label={row.from ? `Starts at ${row.from}` : "Give it a time"} line={row.fixed ? "It has a reminder, which moves with it." : row.pinned ? "You put it here." : row.from ? "Magnus put it here." : null} onPress={() => void time()} />
      <Label>{routine ? `How long, just this day` : row.guessed ? "How long? Magnus guessed" : "How long"}</Label>
      <Row gap={6} style={{ flexWrap: "wrap" }}>
        {[...new Set([...LENGTHS, row.minutes])].sort((a, b) => a - b).map((m) => <Chip key={m} label={span(m)} selected={m === row.minutes && !row.guessed} onPress={() => (m === row.minutes && !row.guessed ? onClose() : act({ op: "length", key, minutes: m }))} />)}
      </Row>
      <Label>{routine ? "Not this day" : "Another day"}</Label>
      <Row gap={6} style={{ flexWrap: "wrap" }}>
        {routine ? <Chip icon="x" label="Leave it out" onPress={() => act({ op: "day", key, to: null })} /> : (
          <>
            <Chip icon="arrow-right" label={day === today ? "Tomorrow" : dayTitle(next, today)} onPress={() => act({ op: "day", key, to: next })} />
            <Chip icon="calendar-dots" label="Pick a day" onPress={() => void length()} />
            <Chip icon="x" label="No day" onPress={() => act({ op: "day", key, to: null })} />
          </>
        )}
      </Row>
      <Row gap={8}>
        {day === today ? <Button small kind="secondary" icon="check" title="Done" style={{ flexGrow: 1, minHeight: 46 }} onPress={() => void done()} /> : null}
        <Button small kind="secondary" icon="arrow-up-right" title="Open" style={{ flexGrow: 1, minHeight: 46 }} onPress={() => { onClose(); router.push(row.itemId ? `/item/${row.itemId}` : "/routines"); }} />
      </Row>
    </Sheet>
  );
}

/** "I'll choose": tick what can wait, and it all moves together. */
function ChooseSheet({ plan, day, today, busy, onClose, change }: { plan: DayPlan; day: string; today: string; busy: boolean; onClose: () => void; change: ReturnType<typeof usePlanChanges>["change"] }) {
  const t = useTheme();
  const [on, setOn] = useState<string[]>([]);
  const things = useMemo(() => [...plan.out.map((o) => ({ ...o, fixed: false })), ...plan.rows.filter((r) => r.key).map((r) => ({ ...r, key: r.key! }))], [plan]);
  const to = plan.cuts.find((c) => c.to)?.to ?? addDaysYmd(day, 1);
  const where = to === addDaysYmd(today, 1) ? "tomorrow" : dayTitle(to, today);
  const freed = things.filter((x) => on.includes(x.key)).reduce((s, x) => s + x.minutes, 0);
  const routineOnly = on.length > 0 && on.every((k) => k.startsWith("routine"));
  return (
    <Sheet visible onClose={onClose} title="What can wait?">
      <Muted>{plan.headline}. {on.length ? `That frees ${span(freed)}.` : "Tick what can go."} Routines just skip this day.</Muted>
      <View>
        {things.map((x) => {
          const yes = on.includes(x.key);
          return (
            <Pressable key={x.key} onPress={() => setOn(yes ? on.filter((k) => k !== x.key) : [...on, x.key])} accessibilityRole="checkbox" accessibilityState={{ checked: yes }} accessibilityLabel={x.title}
              style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50 }}>
              <Icon name={yes ? "check-circle" : "circle"} size={24} color={yes ? t.ink : t.muted} />
              <Body style={{ flex: 1 }} numberOfLines={2}>{x.title}</Body>
              <Muted>{lengthText(x)}</Muted>
            </Pressable>
          );
        })}
      </View>
      <Button title={on.length ? (routineOnly ? "Leave out for this day" : `Move to ${where}`) : "Pick at least one"} disabled={!on.length} busy={busy}
        onPress={() => { onClose(); void change(...on.map((key) => ({ op: "day" as const, key, to: key.startsWith("routine") ? null : to }))); }} />
    </Sheet>
  );
}

/** Say or type a change: "gym at 8, photos on Sunday". */
function SayBar({ busy, onSay }: { busy: boolean; onSay: (text: string) => Promise<boolean> }) {
  const t = useTheme();
  const [text, setText] = useState("");
  const voice = useDictation();
  const [sending, setSending] = useState(false);
  async function send(words: string) {
    const w = words.trim();
    if (!w || sending) return;
    setText(w);
    setSending(true);
    if (await onSay(w)) setText("");
    setSending(false);
  }
  const mic = async () => { if (voice.listening) await send(await voice.stop()); else await voice.start(); };
  return (
    <Row gap={4} style={{ backgroundColor: t.surface, borderWidth: 1, borderColor: voice.listening ? t.tone.time.dye : t.line, borderRadius: 18, paddingLeft: 14, paddingRight: 4, minHeight: 52 }}>
      <TextInput value={voice.listening ? voice.live : text} onChangeText={setText} editable={!voice.listening && !sending} placeholder={voice.listening ? "Listening…" : "Change it: gym at 8, photos Sunday"} placeholderTextColor={t.muted}
        accessibilityLabel="Say what to change" returnKeyType="send" onSubmitEditing={() => void send(text)} style={{ flex: 1, fontFamily: font.body, fontSize: 16, color: t.ink, paddingVertical: 10 }} />
      {sending ? <ActivityIndicator style={{ marginRight: 12 }} color={t.ink} />
        : text.trim() && !voice.listening ? <IconButton icon="arrow-up" label="Send" disabled={busy} onPress={() => void send(text)} />
          : <IconButton icon={voice.listening ? "stop" : "microphone"} label={voice.listening ? "Stop and send" : "Say what to change"} disabled={busy} onPress={() => void mic()} />}
    </Row>
  );
}
