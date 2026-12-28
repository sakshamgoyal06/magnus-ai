import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { Icon, Tile } from "../components/Icon";
import { TIME_COLUMN } from "../components/ItemRow";
import { BackBar, Body, Button, Card, Chip, Divider, Empty, Field, H1, H2, H3, IconButton, Label, Mono, Muted, PillarMark, Row, Screen, Sheet, Toggle } from "../components/ui";
import { useCached } from "../lib/hooks";
import { hhmm, pickTime } from "../lib/pickTime";
import {
  blankDraft, DAY_LONG, describe, draftBody, draftOf, LETTER, PART_LABEL, PARTS, PRIORITY_LABEL, span, STARTERS, toggleDay, toMin, toTime, typicalDay, WEEK, weekdayOf,
  type DayLoad, type DayState, type Draft, type Part, type Priority, type Rhythm, type RoutineView, type Weekday,
} from "../lib/rhythm";
import { rhythmApi } from "../lib/rhythmApi";
import { capture } from "../lib/sync";
import { font, PILLAR_LABEL, PILLARS, useTheme } from "../lib/theme";

const MINUTES = [10, 20, 30, 45, 60, 90];
const clockDate = (t: string) => { const d = new Date(); d.setHours(0, toMin(t), 0, 0); return d; };

/**
 * Your normal week: whether it fits, what one day of it looks like, and the routines that make it up.
 * Goals say where you're going; this is what the days are made of.
 */
export default function Routines() {
  const t = useTheme();
  const { add } = useLocalSearchParams<{ add?: string }>();
  const { data, setData, offline, error } = useCached<Rhythm>("rhythm", () => rhythmApi.get(), ["rhythm", "items"]);
  const [day, setDay] = useState<Weekday>(() => weekdayOf(new Date()));
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState<{ draft: Draft; was: RoutineView | null } | null>(null);
  const [parts, setParts] = useState<Record<string, Part>>({});
  useEffect(() => { if (add) setForm({ draft: blankDraft(), was: null }); }, [add]);

  async function run(key: string, fn: () => Promise<Rhythm>): Promise<boolean> {
    setBusy(key);
    try { setData(await fn()); return true; }
    catch (e) { Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); return false; }
    finally { setBusy(null); }
  }

  const header = <BackBar right={data ? <IconButton icon="plus" label="Add a routine" size={24} onPress={() => setForm({ draft: blankDraft(), was: null })} /> : null} />;
  if (!data) {
    return <Screen header={header}><H1>Your normal week</H1><Muted>{offline ? "Offline. This loads when you're back online." : error ?? "Loading…"}</Muted></Screen>;
  }

  const { check } = data;
  const unset = data.routines.filter((r) => r.needs_when);
  const routines = data.routines.filter((r) => r.kind === "routine");
  const doable = check.suggestions.filter((s) => s.patches.length);
  const work = data.routines.find((r) => r.link === "work") ?? null;

  function editWork() {
    if (work) return setForm({ draft: draftOf(work), was: work });
    const a = data!.assumedWork;
    setForm({ draft: blankDraft({ ...STARTERS.find((s) => s.label === "Work")!.draft, ...(a ? { at: a.time, minutes: a.minutes, days: a.days } : {}) }), was: null });
  }
  /** Only where a guess is offered: the server keeps these at 9:00 until this is tapped. */
  async function setTimes() {
    await run("times", async () => {
      let last: Rhythm = data!;
      for (const r of unset) last = await rhythmApi.edit(r.id, { part: parts[r.id] ?? (r.part === "any" ? "evening" : r.part) });
      return last;
    });
  }
  function talk() {
    void capture({ kind: "text", text: "Look at my normal week. Is it realistic? What should I cut, split across days or do fewer times a week, and what matters most?" });
    router.push("/chat");
  }
  async function changeDay(which: "wake" | "shutdown") {
    const at = await pickTime(clockDate(data!.day[which]));
    if (at) await run("day", () => rhythmApi.day({ [which]: hhmm(at) }));
  }

  return (
    <Screen header={header}>
      <H1>Your normal week</H1>

      {unset.length ? (
        <Card style={{ gap: 14 }}>
          <View>
            <H2>When do you do these?</H2>
            <Muted>Nobody asked, so they all landed on 9:00. Pick a part of the day and each gets its own time.</Muted>
          </View>
          {unset.map((r) => (
            <View key={r.id} style={{ gap: 8 }}>
              <Row gap={8}><PillarMark pillar={r.pillar} size={18} /><H3 style={{ flex: 1 }}>{r.title}</H3></Row>
              <Row gap={6} style={{ flexWrap: "wrap" }}>
                {PARTS.map((p) => <Chip key={p} label={PART_LABEL[p]} selected={(parts[r.id] ?? (r.part === "any" ? "evening" : r.part)) === p} onPress={() => setParts({ ...parts, [r.id]: p })} />)}
              </Row>
            </View>
          ))}
          <Button title={unset.length === 1 ? "Set this time" : "Set these times"} busy={busy === "times"} disabled={!!busy} onPress={() => void setTimes()} />
        </Card>
      ) : null}

      {!data.routines.length ? (
        <Card>
          <Empty icon="repeat" title="What does a normal day look like?" line="Add what you do on most days and when you work. Magnus finds the times, reminds you, and says when it's too much." />
        </Card>
      ) : (
        <>
          <Card style={{ gap: 14 }}>
            <Row gap={12} style={{ alignItems: "flex-start" }}>
              <Icon name={check.level === "over" ? "warning-circle" : "check-circle"} size={26} color={check.level === "over" ? t.critical : t.ink} />
              <View style={{ flex: 1 }}><H2>{check.headline}</H2><Muted>{check.line}</Muted></View>
            </Row>
            <Row gap={6} style={{ alignItems: "flex-end" }}>
              {check.days.map((l) => <DayBar key={l.day} load={l} selected={l.day === day} onPress={() => setDay(l.day)} />)}
            </Row>
            {check.suggestions.map((s) => (
              <View key={s.id} style={{ gap: 10 }}>
                <Divider />
                <Row gap={12}>
                  <View style={{ flex: 1 }}><H3>{s.title}</H3><Muted>{s.why}</Muted></View>
                  {s.patches.length ? <Button small kind="secondary" title="Do it" busy={busy === s.id} disabled={!!busy} onPress={() => void run(s.id, () => rhythmApi.apply([s.id]))} /> : null}
                </Row>
              </View>
            ))}
            <Row gap={8} style={{ flexWrap: "wrap" }}>
              {doable.length > 1 ? <Button small title={`Do all ${doable.length}`} busy={busy === "all"} disabled={!!busy} onPress={() => void run("all", () => rhythmApi.apply(doable.map((s) => s.id)))} /> : null}
              <Button small kind="ghost" icon="chat-circle" title="Talk it through" onPress={talk} />
            </Row>
          </Card>

          <H2>A typical {DAY_LONG[day]}</H2>
          <Card style={{ gap: 0, paddingVertical: 8 }}>
            {typicalDay(data, day).map((s, i) => s.kind === "thing" ? (
              <Pressable key={i} accessibilityRole="button" onPress={() => (s.routine ? setForm({ draft: draftOf(s.routine), was: s.routine }) : editWork())}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, opacity: pressed ? 0.6 : 1 })}>
                <Mono style={{ width: TIME_COLUMN }}>{s.time}</Mono>
                <Tile name={s.clash ? "warning-circle" : s.routine?.kind === "routine" ? "repeat" : "briefcase"} pillar={s.routine?.pillar ?? null} color={s.clash ? t.critical : undefined} size={34} />
                <View style={{ flex: 1 }}>
                  <Body>{s.title}</Body>
                  <Muted>{s.clash ? "Overlaps something else" : s.routine ? `Till ${s.end}` : `Till ${s.end}. My guess, tap to set yours`}</Muted>
                </View>
              </Pressable>
            ) : (
              <Row key={i} gap={12} style={{ minHeight: 34 }}>
                <Mono style={{ width: TIME_COLUMN }}>{s.time}</Mono>
                <Muted>{s.kind === "free" ? `${span(s.minutes)} free` : s.title}</Muted>
              </Row>
            ))}
          </Card>
        </>
      )}

      {!routines.length || routines.length < 3 ? (
        <>
          <H2>Start with one of these</H2>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            {STARTERS.filter((s) => !data.routines.some((r) => r.title.toLowerCase() === s.draft.title.toLowerCase()))
              .map((s) => <Chip key={s.label} label={s.label} icon={s.icon} onPress={() => setForm({ draft: { ...s.draft }, was: null })} />)}
          </Row>
        </>
      ) : null}

      {routines.length ? (
        <>
          <H2>Routines</H2>
          <Card style={{ gap: 0, paddingVertical: 8 }}>
            {routines.map((r) => (
              <Pressable key={r.id} accessibilityRole="button" accessibilityLabel={`${r.title}, ${describe(r)}`} onPress={() => setForm({ draft: draftOf(r), was: r })}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
                <PillarMark pillar={r.pillar} size={22} />
                <View style={{ flex: 1 }}>
                  <Body>{r.title}</Body>
                  <Muted>{[r.paused ? "Paused for now" : null, describe(r), r.priority === "should" ? null : PRIORITY_LABEL[r.priority].toLowerCase(), r.remind ? null : "no ping"].filter(Boolean).join(" · ")}</Muted>
                </View>
                {r.strip.some((x) => x !== "off") ? <Strip strip={r.strip} /> : null}
              </Pressable>
            ))}
          </Card>
        </>
      ) : null}

      <H2>Your day</H2>
      <Card style={{ gap: 0, paddingVertical: 8 }}>
        <Clock label="Wake up" value={data.day.wake} onPress={() => void changeDay("wake")} />
        <Clock label="Work" value={work ? describe(work) : data.assumedWork ? `${data.assumedWork.time} to ${data.assumedWork.end}?` : "Not set"} onPress={editWork} />
        <Clock label="Day ends" value={data.day.shutdown} onPress={() => void changeDay("shutdown")} />
      </Card>

      {form ? (
        <RoutineForm key={form.was?.id ?? "new"} draft={form.draft} was={form.was} saving={busy === "form"} onClose={() => setForm(null)}
          onSave={async (d) => {
            const body = draftBody(d, form.was);
            if (await run("form", () => (form.was ? rhythmApi.edit(form.was.id, body) : rhythmApi.add(body)))) setForm(null);
          }}
          onStop={form.was ? () => Alert.alert(`Stop ${form.was!.title}?`, "No more reminders. What you've done so far is kept.", [
            { text: "Keep it", style: "cancel" },
            { text: "Stop", style: "destructive", onPress: () => void run("form", () => rhythmApi.stop(form.was!.id)).then((ok) => { if (ok) setForm(null); }) },
          ]) : undefined} />
      ) : null}
    </Screen>
  );
}

/** One weekday: how much of the waking day is spoken for. Past full it warns. */
function DayBar({ load, selected, onPress }: { load: DayLoad; selected: boolean; onPress: () => void }) {
  const t = useTheme();
  const used = Math.max(0, Math.min(1, (load.awake - load.left) / Math.max(1, load.awake)));
  const over = load.level === "over";
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }}
      accessibilityLabel={`${DAY_LONG[load.day]}: ${over ? `${span(-load.left)} too much` : `${span(load.left)} left`}`} style={{ flex: 1, alignItems: "center", gap: 6 }}>
      <View style={{ alignSelf: "stretch", height: 64, borderRadius: 8, backgroundColor: t.raised, overflow: "hidden", justifyContent: "flex-end" }}>
        <View style={{ height: `${used * 100}%`, backgroundColor: over ? t.critical : selected ? t.ink : t.muted }} />
      </View>
      <Text style={{ fontFamily: selected ? font.headingBold : font.bodyMedium, fontSize: 14, color: selected ? t.ink : t.muted }}>{LETTER[load.day]}</Text>
    </Pressable>
  );
}

/** The last seven days: solid done, ring missed, dash let go. */
function Strip({ strip }: { strip: DayState[] }) {
  const t = useTheme();
  return (
    <Row gap={4} style={{ width: 74 }}>
      {strip.map((s, i) => (
        <View key={i} accessibilityLabel={s} style={{
          width: 7, height: s === "skipped" ? 2 : 7, borderRadius: 4, backgroundColor: s === "done" ? t.ink : s === "skipped" ? t.muted : "transparent",
          borderWidth: s === "missed" ? 1.5 : 0, borderColor: t.muted,
        }} />
      ))}
    </Row>
  );
}

function Clock({ label, value, onPress }: { label: string; value: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 48, opacity: pressed ? 0.6 : 1 })}>
      <Body style={{ flex: 1 }}>{label}</Body><Mono>{value}</Mono><Icon name="caret-right" size={16} color={t.muted} />
    </Pressable>
  );
}

function RoutineForm({ draft, was, saving, onSave, onStop, onClose }: {
  draft: Draft; was: RoutineView | null; saving: boolean; onSave: (d: Draft) => Promise<void>; onStop?: () => void; onClose: () => void;
}) {
  const [d, setD] = useState(draft);
  const set = (x: Partial<Draft>) => setD((cur) => ({ ...cur, ...x }));
  const block = d.kind === "block";
  const wrap = { flexWrap: "wrap" as const };
  async function exact() {
    const at = await pickTime(clockDate(d.at ?? was?.time ?? { morning: "07:00", afternoon: "13:00", evening: "18:00", night: "21:00", any: "18:00" }[d.part]));
    if (at) set({ at: hhmm(at) });
  }
  async function until() {
    const from = toMin(d.at ?? "10:00");
    const at = await pickTime(clockDate(toTime(from + d.minutes)));
    // Past midnight counts to the end of the day; the plan is one day long.
    if (at) { const to = toMin(hhmm(at)); set({ minutes: Math.max(15, (to > from ? to : 1439) - from) }); }
  }
  return (
    <Sheet visible onClose={onClose} title={was ? was.title : block ? "Time that's taken" : "Something you do regularly"}>
      <Field label="What" value={d.title} onChangeText={(title) => set({ title })} placeholder={block ? "Work, college, commute" : "Gym, read, journal"} autoFocus={!was && !d.title} />
      {!was ? (
        <Row gap={6} style={wrap}>
          <Chip label="I do it" icon="repeat" selected={!block} onPress={() => set({ kind: "routine", remind: true, at: null })} />
          <Chip label="Time is taken" icon="briefcase" selected={block} onPress={() => set({ kind: "block", remind: false, at: d.at ?? "10:00", minutes: Math.max(60, d.minutes), timesPerWeek: null })} />
        </Row>
      ) : null}

      {block ? (
        <>
          <Label>Hours</Label>
          <Row gap={6} style={wrap}>
            <Chip label={`From ${d.at ?? "10:00"}`} onPress={() => void exact()} />
            <Chip label={`To ${toTime(toMin(d.at ?? "10:00") + d.minutes)}`} onPress={() => void until()} />
          </Row>
        </>
      ) : (
        <>
          <Label>When in the day</Label>
          <Row gap={6} style={wrap}>
            {([...PARTS, "any"] as Part[]).map((p) => <Chip key={p} label={PART_LABEL[p]} selected={!d.at && d.part === p} onPress={() => set({ part: p, at: null })} />)}
            <Chip label={d.at ? `At ${d.at}` : "Exact time"} icon="timer" selected={!!d.at} onPress={() => void exact()} />
          </Row>
          {!d.at ? <Muted>{was && !was.at && was.part === d.part && !was.needs_when ? `Now at ${was.time}.` : "Magnus picks a free time, around the rest."}</Muted> : null}
        </>
      )}

      <Label>Days</Label>
      <Row style={{ justifyContent: "space-between" }}>
        {WEEK.map((x) => <DayDot key={x} day={x} on={!d.timesPerWeek && d.days.includes(x)} onPress={() => set({ days: d.timesPerWeek ? [x] : toggleDay(d.days, x), timesPerWeek: null })} />)}
      </Row>
      {!block ? (
        <Row gap={6} style={wrap}>
          <Chip label="Every day" selected={!d.timesPerWeek && d.days.length === 7} onPress={() => set({ days: [...WEEK], timesPerWeek: null })} />
          {[2, 3, 4, 5].map((n) => <Chip key={n} label={`${n} times a week`} selected={d.timesPerWeek === n} onPress={() => set({ timesPerWeek: n })} />)}
        </Row>
      ) : null}
      {d.timesPerWeek ? <Muted>Magnus picks the days with the most room.</Muted> : null}

      {!block ? (
        <>
          <Label>How long</Label>
          <Row gap={6} style={wrap}>
            {[...new Set([...MINUTES, d.minutes])].sort((a, b) => a - b).map((m) => <Chip key={m} label={span(m)} selected={d.minutes === m} onPress={() => set({ minutes: m })} />)}
          </Row>
          <Label>On a crowded day</Label>
          <Row gap={6} style={wrap}>
            {([["must", "Has to happen"], ["should", "Usually happens"], ["nice", "Can slip"]] as [Priority, string][]).map(([p, l]) => <Chip key={p} label={l} selected={d.priority === p} onPress={() => set({ priority: p })} />)}
          </Row>
          <Row><Body style={{ flex: 1 }}>Remind me</Body><Toggle label="Remind me" value={d.remind} onValueChange={(remind) => set({ remind })} /></Row>
        </>
      ) : null}

      <Label>Part of</Label>
      <Row gap={6} style={wrap}>
        {PILLARS.map((p) => <Chip key={p} label={PILLAR_LABEL[p]} icon={p} pillar={p} selected={d.pillar === p} onPress={() => set({ pillar: d.pillar === p ? null : p })} />)}
      </Row>
      <Button title={was ? "Save" : "Add"} busy={saving} disabled={!d.title.trim()} onPress={() => void onSave(d)} />
      {onStop ? <Button kind="ghost" title="Stop this" disabled={saving} onPress={onStop} /> : null}
    </Sheet>
  );
}

function DayDot({ day, on, onPress }: { day: Weekday; on: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} hitSlop={4} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={DAY_LONG[day]}
      style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: on ? t.action : t.raised }}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: on ? t.actionInk : t.ink }}>{LETTER[day]}</Text>
    </Pressable>
  );
}
