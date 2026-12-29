import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, BackHandler, Pressable, ScrollView, Share, Text, View, type ScrollViewInstance } from "react-native";
import { Icon } from "../../components/Icon";
import { Confetti } from "../../components/NewYearBits";
import { HoldButton, StepsEditor, Term, WayThere } from "../../components/PathBits";
import { Body, Button, Card, Chip, Divider, Field, H1, H2, H3, IconButton, Label, Muted, Notice, Row, Screen, Sheet } from "../../components/ui";
import { api } from "../../lib/api";
import { getKv, setKv } from "../../lib/db";
import { ymd } from "../../lib/logic";
import {
  blankDraft, dueChoices, fitLine, goalWords, nextName, niceDay, pickDays, planWords, ready, STAGES, tellText, type PathDraft, type PathView, type PMilestone, type Stage,
} from "../../lib/path";
import { keepView, pathApi, type Laid } from "../../lib/pathApi";
import { pickDate } from "../../lib/pickTime";
import { DAY_LONG, describeDays, LETTER, PART_LABEL, PARTS, span, WEEK, toggleDay, type Rhythm } from "../../lib/rhythm";
import { rhythmApi } from "../../lib/rhythmApi";
import { newId } from "../../lib/sync";
import { font, PILLAR_LABEL, PILLARS, useTheme } from "../../lib/theme";
import type { Goal } from "../../lib/types";

const KEY = "path.draft";
const MORE = "Anything else I should know?";
const LENGTHS = [10, 15, 25, 45, 60, 90];

/**
 * Turn a goal into days: what it is, where you stand, when you can work on it, the milestones, the steps to the
 * first one, what you'll do when it gets hard, then lock it in. Magnus writes the plan and everything in it can
 * be changed. The draft stays on the phone, so leaving halfway picks up where you were.
 */
export default function NewPath() {
  const t = useTheme();
  const params = useLocalSearchParams<{ goalId?: string; from?: string }>();
  const today = ymd(new Date());
  const [d, setD] = useState<PathDraft>(() => {
    const kept = getKv<PathDraft>(KEY);
    // Coming from a goal picks up its own draft, never another goal's.
    if (kept && (params.goalId ? kept.goalId === params.goalId : true)) return kept;
    return { ...blankDraft(newId()), goalId: params.goalId ?? null };
  });
  const [goals, setGoals] = useState<Goal[]>([]);
  const [lockedIds, setLockedIds] = useState<string[]>([]);
  const [rhythm, setRhythm] = useState<Rhythm | null>(null);
  const [busy, setBusy] = useState<"questions" | "plan" | "fit" | "lock" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState<PathView | null>(null);
  const [editing, setEditing] = useState<PMilestone | null>(null);
  const [asking, setAsking] = useState(false);
  const [feedback, setFeedback] = useState("");
  const scroll = useRef<ScrollViewInstance>(null);

  const update = (patch: Partial<PathDraft>) => setD((cur) => ({ ...cur, ...patch }));
  useEffect(() => { if (!locked) setKv(KEY, d); }, [d, locked]);

  const fill = (g: Goal): Partial<PathDraft> => ({
    goalId: g.id, pillar: g.pillar, title: g.title, why: g.why ?? "", measure: g.measure ?? "", due: g.due_date && g.due_date > today ? g.due_date : null,
    small: g.minimum ?? "", obstacle: g.fail_safe ?? { if: "", then: "" },
  });
  useEffect(() => {
    void Promise.all([api.goals(), pathApi.list().catch(() => ({ paths: [] as PathView[] }))]).then(([g, p]) => {
      setGoals(g.goals.filter((x) => x.status === "focus" || x.status === "waiting"));
      setLockedIds(p.paths.map((x) => x.goal.id));
      const mine = g.goals.find((x) => x.id === params.goalId);
      if (mine) setD((cur) => (cur.title ? cur : { ...cur, ...fill(mine) }));
    }).catch(() => {});
    void rhythmApi.get().then((r) => { setRhythm(r); setD((cur) => (cur.days.length ? cur : { ...cur, days: pickDays(r.check.days) })); })
      .catch(() => setD((cur) => (cur.days.length ? cur : { ...cur, days: ["mon", "wed", "fri", "sat"] })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const at = STAGES.indexOf(d.stage);
  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  const goTo = (stage: Stage) => { void Haptics.selectionAsync(); setError(null); update({ stage }); top(); };

  /** Magnus's questions, once per goal wording. They can be skipped, and so can waiting for them. */
  async function askQuestions(cur: PathDraft) {
    setBusy("questions");
    try {
      const { questions } = await pathApi.questions(cur);
      setD((x) => (goalWords(x) === goalWords(cur) ? { ...x, questions } : x));
    } catch { update({ questions: [] }); } finally { setBusy(null); }
  }
  async function makePlan(cur: PathDraft, change?: string) {
    setBusy("plan"); setError(null);
    try {
      const p = await pathApi.draft(cur, change);
      setD((x) => ({
        ...x, milestones: p.milestones, fit: p.fit, week: p.week, by: p.by, madeFrom: planWords(cur), obstacles: p.obstacles,
        small: x.small.trim() ? x.small : p.small, obstacle: x.obstacle.if.trim() ? x.obstacle : { if: "", then: "" },
      }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  /** New dates after a change to the plan. */
  async function refit(cur: PathDraft) {
    setBusy("fit"); setError(null);
    try {
      const l: Laid = await pathApi.fit(cur);
      setD((x) => ({ ...x, milestones: l.milestones, fit: l.fit, week: l.week, madeFrom: planWords(x) }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  const change = (patch: Partial<PathDraft>) => { const next = { ...d, ...patch }; setD(next); void refit(next); };

  function next() {
    const to = STAGES[at + 1];
    if (!to) return;
    if (d.stage === "goal") {
      const words = goalWords(d);
      const kept = getKv<string>(`${KEY}.asked`) === words && d.questions;
      if (!kept) { setKv(`${KEY}.asked`, words); const cur = { ...d, questions: null, answers: {} }; setD(cur); void askQuestions(cur); }
    }
    if (d.stage === "week" && d.madeFrom !== planWords(d)) void makePlan(d);
    // Steps may have changed how long the first stretch takes.
    if (d.stage === "steps") void refit(d);
    goTo(to);
  }
  function back() {
    if (at > 0 && !locked) goTo(STAGES[at - 1]!);
    else router.back();
  }
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => sub.remove();
  });

  async function lock() {
    setBusy("lock"); setError(null);
    try {
      const p = await pathApi.lock(d);
      setKv(KEY, null); setKv(`${KEY}.asked`, null);
      keepView(p);
      setLocked(p); top();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  const startOver = () => Alert.alert("Start over?", "This clears what you've filled in here.", [{ text: "Keep it", style: "cancel" },
    { text: "Start over", style: "destructive", onPress: () => { setD({ ...blankDraft(newId()), days: rhythm ? pickDays(rhythm.check.days) : ["mon", "wed", "fri", "sat"] }); setKv(`${KEY}.asked`, null); top(); } }]);

  const pillar = d.pillar ?? "wisdom";
  const first = d.milestones[0];
  const planning = busy === "plan" || (!!error && d.stage === "way" && !d.milestones.length);

  if (locked) return <Locked path={locked} today={today} />;

  return (
    <Screen scroll={false} pad={false}
      header={
        <Row gap={4} style={{ paddingHorizontal: 8, height: 52 }}>
          <IconButton icon={at ? "arrow-left" : "x"} size={24} label={at ? "Back" : "Close"} onPress={back} />
          <View style={{ flex: 1, flexDirection: "row", gap: 5 }} accessibilityRole="progressbar" accessibilityLabel={`Step ${at + 1} of ${STAGES.length}`}>
            {STAGES.map((s, i) => <View key={s} style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: i <= at ? (d.pillar ? t.dye[pillar] : t.ink) : t.raised }} />)}
          </View>
          <IconButton icon="arrow-counter-clockwise" label="Start over" size={20} color={t.muted} onPress={startOver} />
        </Row>
      }>
      <ScrollView ref={scroll as never} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24, gap: 16 }} keyboardShouldPersistTaps="handled">
        {d.stage === "goal" ? (
          <>
            <H1>What do you want to make happen?</H1>
            {!d.goalId && !d.title && goals.some((g) => !lockedIds.includes(g.id)) ? (
              <Card style={{ gap: 0, paddingVertical: 6 }}>
                {goals.filter((g) => !lockedIds.includes(g.id)).slice(0, 6).map((g, i) => (
                  <Pressable key={g.id} onPress={() => update(fill(g))} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: "row", gap: 12, alignItems: "center", minHeight: 52, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderColor: t.line, opacity: pressed ? 0.6 : 1 })}>
                    <Icon name={g.pillar} size={20} color={t.pillar[g.pillar]} /><Body style={{ flex: 1 }}>{g.title}</Body><Icon name="caret-right" size={16} color={t.muted} />
                  </Pressable>
                ))}
              </Card>
            ) : null}
            <Field label={d.title || d.goalId ? "The goal" : "Or a new one"} value={d.title} onChangeText={(title) => update({ title })} placeholder="Read 12 books, run a 10k, launch the shop" multiline />
            <View style={{ gap: 8 }}>
              <Label>Which part of life</Label>
              <Row gap={8} style={{ flexWrap: "wrap" }}>{PILLARS.map((p) => <Chip key={p} label={PILLAR_LABEL[p]} icon={p} pillar={p} selected={d.pillar === p} onPress={() => update({ pillar: p })} />)}</Row>
            </View>
            <View style={{ gap: 8 }}>
              <Label>By when</Label>
              <Row gap={8} style={{ flexWrap: "wrap" }}>
                {dueChoices(today).map((c) => <Chip key={c.label} label={c.label} selected={d.due === c.due} onPress={() => update({ due: c.due })} />)}
                <Chip icon="calendar-dots" label={d.due && !dueChoices(today).some((c) => c.due === d.due) ? niceDay(d.due, today) : "Pick a day"} selected={!!d.due && !dueChoices(today).some((c) => c.due === d.due)}
                  onPress={() => void pickDate(d.due ? new Date(`${d.due}T12:00:00`) : new Date()).then((x) => { if (x && ymd(x) > today) update({ due: ymd(x) }); })} />
              </Row>
            </View>
            <Field label="Why it matters to you" value={d.why} onChangeText={(why) => update({ why })} placeholder="You'll read this on the hard days" multiline />
            <Field label="How you'll know it's done" value={d.measure} onChangeText={(measure) => update({ measure })} placeholder="Something you could point at" multiline />
          </>
        ) : null}

        {d.stage === "now" ? (
          <>
            <H1>Where are you now?</H1>
            <Body color={t.muted}>So the first steps start from the right place. Skip any of these.</Body>
            {!d.questions ? <Waiting line="Magnus is thinking about what to ask" /> : d.questions.map((q) => (
              <View key={q.q} style={{ gap: 8 }}>
                <H3>{q.q}</H3>
                <Row gap={8} style={{ flexWrap: "wrap" }}>
                  {q.options.map((o) => <Chip key={o} label={o} selected={d.answers[q.q] === o} onPress={() => setD((c) => ({ ...c, answers: { ...c.answers, [q.q]: c.answers[q.q] === o ? "" : o } }))} />)}
                </Row>
              </View>
            ))}
            {d.questions ? <Field label="Anything else Magnus should know" value={d.answers[MORE] ?? ""} onChangeText={(a) => setD((c) => ({ ...c, answers: { ...c.answers, [MORE]: a } }))} placeholder="What you've tried, what you have, what you don't want" multiline /> : null}
          </>
        ) : null}

        {d.stage === "week" ? (
          <>
            <H1>When will you work on it?</H1>
            <Body color={t.muted}>Fewer days you'll keep beat more days you won't. Under each day is the time you have free in a normal week.</Body>
            <Row gap={6}>
              {WEEK.map((day) => {
                const load = rhythm?.check.days.find((x) => x.day === day);
                const on = d.days.includes(day);
                return (
                  <Pressable key={day} onPress={() => update({ days: toggleDay(d.days, day) })} accessibilityRole="button" accessibilityState={{ selected: on }}
                    accessibilityLabel={`${DAY_LONG[day]}${load ? `, ${load.left > 0 ? `${span(Math.round(load.left / 15) * 15)} free` : "full"}` : ""}`}
                    style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 2, paddingVertical: 10, borderRadius: 14, backgroundColor: on ? t.dye[pillar] : t.raised, opacity: pressed ? 0.8 : 1 })}>
                    <Text style={{ fontFamily: font.headingBold, fontSize: 17, color: on ? t.onDye : t.ink }}>{LETTER[day]}</Text>
                    {load ? <Text style={{ fontFamily: font.bodyMedium, fontSize: 12, color: on ? t.onDye : t.muted }}>{load.left > 45 ? `${Math.round(load.left / 60)}h` : load.left > 0 ? `${Math.round(load.left)}m` : "full"}</Text> : null}
                  </Pressable>
                );
              })}
            </Row>
            <View style={{ gap: 8 }}>
              <Label>For how long</Label>
              <Row gap={8} style={{ flexWrap: "wrap" }}>{LENGTHS.map((m) => <Chip key={m} label={span(m)} selected={d.minutes === m} onPress={() => update({ minutes: m })} />)}</Row>
            </View>
            <View style={{ gap: 8 }}>
              <Label>When in the day</Label>
              <Row gap={8} style={{ flexWrap: "wrap" }}>{(["any", ...PARTS] as const).map((p) => <Chip key={p} label={p === "any" ? "Magnus picks" : PART_LABEL[p]} selected={d.part === p} onPress={() => update({ part: p })} />)}</Row>
            </View>
            <Muted>{describeDays(d.days)}, {span(d.minutes)} a day. About {span(d.days.length * d.minutes)} a week.</Muted>
          </>
        ) : null}

        {d.stage === "way" ? (
          <>
            <H1>The way there</H1>
            {planning ? (
              error ? <Card style={{ gap: 12 }}><H3>That didn't work</H3><Muted>{error}</Muted><Button small title="Try again" onPress={() => void makePlan(d)} style={{ alignSelf: "flex-start" }} /></Card>
                : <Waiting line="Magnus is working out the way there" more="Milestones first, then small steps to the nearest one. Up to a minute." />
            ) : (
              <>
                <Body color={t.muted}>Each stop is something you can check. Only the first has steps now. The rest get theirs when you arrive, from how it really went. Tap one to change it.</Body>
                <Card style={{ paddingVertical: 18 }}>
                  <WayThere milestones={d.milestones} pillar={pillar} today={today} onPress={setEditing} />
                  <Button small kind="ghost" icon="plus" title="Add a milestone" style={{ alignSelf: "flex-start", marginTop: 12 }}
                    onPress={() => setEditing({ id: "", title: "", proof: "", due: d.due ?? today, sessions: 6, steps: [], reached_on: null })} />
                </Card>
                {d.fit && d.due ? (
                  <Card style={{ gap: 10 }}>
                    <H3>{d.fit.fits ? "It fits" : "It won't fit yet"}</H3>
                    <Body>{fitLine(d.fit, d.due, today)}</Body>
                    {d.fit.fits ? null : (
                      <Row gap={8} style={{ flexWrap: "wrap" }}>
                        <Button small title={`Move it to ${niceDay(d.fit.lands, today)}`} disabled={!!busy} onPress={() => change({ due: d.fit!.lands })} />
                        {d.fit.needDays ? <Button small kind="secondary" title={`${d.fit.needDays} days a week`} disabled={!!busy} onPress={() => change({ days: rhythm ? pickDays(rhythm.check.days, d.fit!.needDays!) : WEEK.slice(0, d.fit!.needDays!) })} /> : null}
                        <Button small kind="secondary" title="Aim smaller" disabled={!!busy} onPress={() => { setFeedback("Make the goal smaller so it fits the time I have"); setAsking(true); }} />
                      </Row>
                    )}
                  </Card>
                ) : null}
                <Row gap={10}>
                  <Button small kind="secondary" icon="magnus" title="Ask for changes" disabled={!!busy} onPress={() => setAsking(true)} />
                  {busy === "fit" ? <ActivityIndicator color={t.muted} /> : null}
                </Row>
                {d.by === "built_in" ? <Muted>Magnus couldn't be reached, so this is a simple plan. Make it yours, or ask for changes to try again.</Muted> : null}
              </>
            )}
          </>
        ) : null}

        {d.stage === "steps" && first ? (
          <>
            <H1>Steps to the first stop</H1>
            <Body color={t.muted}>{first.title}. One step each day you work on it. Miss a day and the same step waits; nothing piles up. Tap a step to change it.</Body>
            <Card style={{ paddingVertical: 8 }}>
              <StepsEditor fresh pillar={pillar} steps={first.steps} onChange={(steps) => update({ milestones: d.milestones.map((m, i) => (i ? m : { ...m, steps })) })} />
            </Card>
          </>
        ) : null}

        {d.stage === "hard" ? (
          <>
            <H1>When it gets hard</H1>
            <Body color={t.muted}>It will. Decide now what you'll do then, so you don't have to on the day.</Body>
            <Field label="The small version, for bad days" value={d.small} onChangeText={(small) => update({ small })} placeholder="Two minutes, and it still counts" multiline hint="Doing this keeps your day. The step waits for a better one." />
            <View style={{ gap: 8 }}>
              <Label>What will most likely get in the way?</Label>
              {d.obstacles.map((o) => {
                const on = d.obstacle.if === o.if;
                return (
                  <Pressable key={o.if} onPress={() => update({ obstacle: on ? { if: "", then: "" } : o })} accessibilityRole="radio" accessibilityState={{ selected: on }}
                    style={({ pressed }) => ({ borderRadius: 14, padding: 14, gap: 2, backgroundColor: on ? t.dye[pillar] : t.surface, borderWidth: 1, borderColor: on ? t.dye[pillar] : t.line, opacity: pressed ? 0.8 : 1 })}>
                    <Text style={{ fontFamily: font.bodySemi, fontSize: 16, lineHeight: 22, color: on ? t.onDye : t.ink }}>If {o.if}</Text>
                    <Text style={{ fontFamily: font.body, fontSize: 15, lineHeight: 21, color: on ? t.onDye : t.muted }}>I'll {o.then}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Field label="Or in your words: if" value={d.obstacle.if} onChangeText={(x) => update({ obstacle: { ...d.obstacle, if: x } })} placeholder="I get home late" />
            <Field label="Then I'll" value={d.obstacle.then} onChangeText={(x) => update({ obstacle: { ...d.obstacle, then: x } })} placeholder="do the small one before dinner" />
            <Field label="Someone to tell" value={d.witness} onChangeText={(witness) => update({ witness })} placeholder="A name, if you like" hint="You send the message yourself. LifeOS never contacts them." />
          </>
        ) : null}

        {d.stage === "lock" ? (
          <>
            <Row gap={10}><Icon name={pillar} size={26} color={t.pillar[pillar]} /><Label>{PILLAR_LABEL[pillar]}</Label></Row>
            <H1 style={{ marginTop: -8 }}>{d.title.trim()}</H1>
            <Card style={{ gap: 14 }}>
              {d.why.trim() ? <><Text style={{ fontFamily: font.bodyMedium, fontSize: 18, lineHeight: 26, color: t.ink }}>“{d.why.trim()}”</Text><Divider /></> : null}
              <Term label="I'll work on it">{describeDays(d.days)}, {span(d.minutes)}{d.week ? `, at ${d.week.time}` : ""}</Term>
              {first ? <Term label={`First stop, by ${niceDay(first.due, today)}`}>{first.title}</Term> : null}
              {d.milestones.length > 1 && d.fit ? <Term label="All of it">{d.milestones.length} milestones, done around {niceDay(d.fit.lands, today)}</Term> : null}
              {d.small.trim() ? <Term label="On a bad day">{d.small.trim()}</Term> : null}
              {d.obstacle.if.trim() && d.obstacle.then.trim() ? <Term label={`If ${d.obstacle.if.trim()}`}>I'll {d.obstacle.then.trim()}</Term> : null}
              {d.witness.trim() ? <Term label="I'm telling">{d.witness.trim()}</Term> : null}
            </Card>
            {(() => {
              const over = d.week?.days.filter((x) => x.level === "over" && d.days.includes(x.day)) ?? [];
              return over.length ? <Notice icon="warning-circle" alarm title={`${over.map((x) => DAY_LONG[x.day]).join(" and ")} ${over.length === 1 ? "is" : "are"} overfull`} line="Pick another day, or a shorter time." onPress={() => goTo("week")} /> : null;
            })()}
            {lockedIds.filter((x) => x !== d.goalId).length >= 3 ? <Muted>You already have {lockedIds.filter((x) => x !== d.goalId).length} goals locked in. Each one more makes the others less likely.</Muted> : null}
            <Muted>Once it's locked, the plan changes only when you change it on purpose: a smaller step, fewer days or a later date, with the reason kept.</Muted>
          </>
        ) : null}
        {error && !planning ? <Muted style={{ color: t.critical }}>{error}</Muted> : null}
      </ScrollView>
      <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 28 }}>
        {d.stage === "lock"
          ? <HoldButton title="Hold to lock it in" holding="Keep holding" pillar={pillar} busy={busy === "lock"} disabled={busy === "fit"} onDone={() => void lock()} />
          : <Button title={d.stage === "goal" ? "Next" : d.stage === "now" ? (Object.values(d.answers).some((a) => a.trim()) ? "Next" : "Skip") : d.stage === "week" ? "Make the plan" : d.stage === "way" ? "See the first steps" : d.stage === "steps" ? "These work" : "Read it through"}
              disabled={!ready(d, d.stage) || (d.stage === "way" && !!busy)} onPress={next} />}
      </View>

      <Sheet visible={asking} onClose={() => setAsking(false)} title="What should change?">
        <Field value={feedback} onChangeText={setFeedback} placeholder="Start smaller. Skip the research, I've done it." multiline autoFocus />
        <Button title="Redo the plan" disabled={!feedback.trim()} onPress={() => { setAsking(false); void makePlan(d, feedback); setFeedback(""); }} />
      </Sheet>
      {editing ? (
        <MilestoneSheet m={editing} canRemove={!!editing.id && d.milestones.length > 1} onClose={() => setEditing(null)}
          onSave={(m) => {
            setEditing(null);
            change({ milestones: m.id ? d.milestones.map((x) => (x.id === m.id ? m : x)) : [...d.milestones, { ...m, id: newId().slice(0, 8) }] });
          }}
          onRemove={() => {
            const i = d.milestones.findIndex((x) => x.id === editing.id);
            const rest = d.milestones.filter((x) => x.id !== editing.id);
            // Without the first one, its steps still lead the way to what's now first.
            if (i === 0 && rest[0] && !rest[0].steps.length) rest[0] = { ...rest[0], steps: editing.steps };
            setEditing(null);
            change({ milestones: rest });
          }} />
      ) : null}
    </Screen>
  );
}

function Waiting({ line, more }: { line: string; more?: string }) {
  const t = useTheme();
  return (
    <Card style={{ alignItems: "center", paddingVertical: 36, gap: 12 }}>
      <ActivityIndicator color={t.ink} size="large" />
      <H3 style={{ textAlign: "center" }}>{line}</H3>
      {more ? <Muted style={{ textAlign: "center" }}>{more}</Muted> : null}
    </Card>
  );
}

function MilestoneSheet({ m, onSave, onRemove, onClose, canRemove }: { m: PMilestone; onSave: (m: PMilestone) => void; onRemove: () => void; onClose: () => void; canRemove: boolean }) {
  const [x, setX] = useState(m);
  return (
    <Sheet visible onClose={onClose} title={m.id ? "Change this milestone" : "Add a milestone"}>
      <Field label="What will be true" value={x.title} onChangeText={(title) => setX({ ...x, title })} placeholder="First draft finished" multiline />
      <Field label="How you'll know" value={x.proof ?? ""} onChangeText={(proof) => setX({ ...x, proof })} placeholder="Something you could point at" multiline />
      {x.steps.length ? null : (
        <View style={{ gap: 8 }}>
          <Label>How much work is it?</Label>
          <Row gap={8} style={{ flexWrap: "wrap" }}>{[...new Set([4, 8, 12, 20, 30, x.sessions])].sort((a, b) => a - b).map((n) => <Chip key={n} label={`${n} sittings`} selected={x.sessions === n} onPress={() => setX({ ...x, sessions: n })} />)}</Row>
        </View>
      )}
      <Button title="Save" disabled={!x.title.trim()} onPress={() => onSave(x)} />
      {canRemove ? <Button kind="ghost" icon="trash" title="Remove it" onPress={onRemove} /> : null}
    </Sheet>
  );
}

/** Locked: what happens first, and a way to start this minute while it's warm. */
function Locked({ path, today }: { path: PathView; today: string }) {
  const t = useTheme();
  const { pillar } = path.goal;
  const s = path.step!;
  const when = path.today.isGoalDay ? "today" : path.today.nextDay ? nextName(path.today.nextDay, today).replace("Tomorrow", "tomorrow") : "";
  return (
    <View style={{ flex: 1 }}>
      <Screen>
        <View style={{ alignItems: "center", gap: 10, paddingTop: 48, paddingBottom: 12 }}>
          <Icon name={pillar} size={72} color={t.dye[pillar]} />
          <H1 style={{ textAlign: "center" }}>Locked in</H1>
          <Body color={t.muted} style={{ textAlign: "center" }}>{path.goal.title}</Body>
        </View>
        <View style={{ backgroundColor: t.dye[pillar], borderRadius: 24, padding: 18, gap: 4 }}>
          <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.onDye }}>Your first step, {when}{path.time ? ` at ${path.time}` : ""}</Text>
          <Text style={{ fontFamily: font.headingBold, fontSize: 24, lineHeight: 31, color: t.onDye }}>{s.title}</Text>
          <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, color: t.onDye }}>{s.minutes} minutes</Text>
        </View>
        <Button title="Start it now" icon="play" onPress={() => router.replace({ pathname: "/focus", params: path.itemId ? { itemId: path.itemId } : {} })} />
        {path.witness ? <Button kind="secondary" icon="share-network" title={`Tell ${path.witness}`} onPress={() => void Share.share({ message: tellText(path, today) }).catch(() => {})} /> : null}
        <Button kind="ghost" title="See the whole path" onPress={() => router.replace({ pathname: "/path/[id]", params: { id: path.goal.id } })} />
        <Muted style={{ textAlign: "center" }}>It's on Today every day you work on it. One step, one tap.</Muted>
      </Screen>
      <Confetti burst={1} />
    </View>
  );
}
