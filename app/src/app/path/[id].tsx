import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, Share, Text, View } from "react-native";
import { Icon } from "../../components/Icon";
import { MessageMenu } from "../../components/ChatParts";
import { Confetti } from "../../components/NewYearBits";
import { DayStrip, StepsEditor, Term, WayThere } from "../../components/PathBits";
import { EditLogSheet, FinishSheet, History, LogSheet, Numbers, Results } from "../../components/GoalLog";
import { MilestoneSheet } from "../../components/MilestoneSheet";
import { PathCard } from "../../components/PathCard";
import { BackBar, Body, Button, Card, Chip, Divider, Field, H1, H2, H3, IconButton, Muted, Notice, ProgressBar, Row, Screen, Sheet } from "../../components/ui";
import { api } from "../../lib/api";
import { boardApi } from "../../lib/board";
import { emit } from "../../lib/bus";
import { useCached } from "../../lib/hooks";
import { ymd } from "../../lib/logic";
import { addMilestone, along, askTitle, logShape, niceDay, spareLine, tellText, whenLine, type ChangeKind, type GoalItem, type GoalLog, type PathView, type PMilestone, type PStep, type PTrack } from "../../lib/path";
import { pathApi } from "../../lib/pathApi";
import { newId } from "../../lib/sync";
import { font, PILLAR_LABEL, useTheme } from "../../lib/theme";

type Ask = "reached" | "plan" | "change";
const REASONS = ["Too much at once", "Bad week", "Life changed", "I underestimated it"];

/** A locked goal's own page: today's step, how it's going, the whole way there, and the promise. */
export default function PathPage() {
  const t = useTheme();
  const params = useLocalSearchParams<{ id: string; ask?: Ask }>();
  const id = String(params.id);
  const today = ymd(new Date());
  const { data: p, setData, refresh, loading, error, offline } = useCached<PathView>(`path.${id}`, () => pathApi.get(id), ["paths", "today"]);
  const [sheet, setSheet] = useState<"steps" | "change" | null>(params.ask === "change" ? "change" : params.ask === "plan" ? "steps" : null);
  const [menu, setMenu] = useState(false);
  const [logDay, setLogDay] = useState<string | null>(null);
  const [finishing, setFinishing] = useState<{ item: GoalItem | null } | null>(null);
  const [log, setLog] = useState<GoalLog | null>(null);
  const [editing, setEditing] = useState<PMilestone | null>(null);
  const [busy, setBusy] = useState(false);
  const [party, setParty] = useState<{ title: string; finished: boolean } | null>(null);

  async function run(job: () => Promise<PathView>) {
    setBusy(true);
    try { setData(await job()); return true; } catch (e) { Alert.alert("That didn't save", e instanceof Error ? e.message : String(e)); return false; } finally { setBusy(false); }
  }
  async function reached(milestoneId = p?.currentId ?? null) {
    if (!p) return;
    const m = p.milestones.find((x) => x.id === milestoneId);
    await run(async () => {
      const r = await pathApi.reached(p, milestoneId);
      setParty({ title: m?.title ?? p.goal.title, finished: r.finished });
      return r.path;
    });
  }
  useEffect(() => { if (params.ask === "reached") void reached(); // they already said yes on Today
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!p) {
    return (
      <Screen header={<BackBar />}>
        {error ? <><H1>No path here yet</H1><Muted>{error}</Muted><Button title="Break it into steps" onPress={() => router.replace({ pathname: "/path/new", params: { goalId: id } })} /></>
          : offline ? <Muted>Offline. This opens when you're back online.</Muted> : <ActivityIndicator color={t.muted} />}
      </Screen>
    );
  }

  const { goal } = p;
  const m = p.milestones.find((x) => x.id === p.currentId);
  const live = p.status === "locked";

  const tracks = p.tracks ?? [];
  const { list } = logShape(p);
  const saveMilestones = (ms: PMilestone[], ts: PTrack[]) => void run(() => pathApi.milestones(id, ms, ts)).then((ok) => { if (ok) setEditing(null); });
  /** One reached opens again; one ahead can be changed. */
  const tapMilestone = (x: PMilestone) => (x.reached_on
    ? Alert.alert(x.title, "Reached. Open it again?", [{ text: "Leave it", style: "cancel" }, { text: "Not yet", onPress: () => void run(() => pathApi.reopen(id, x.id)) }])
    : setEditing(x));

  /** The goal came true: its picture on the Board gets its moment. */
  async function finished() {
    const board = await boardApi.board().catch(() => null);
    const card = board?.cards.find((c) => c.goal_id === goal.id);
    if (card) router.replace({ pathname: "/board/[id]", params: { id: card.id, ask: "came_true" } });
    else router.back();
  }

  if (party) {
    return (
      <View style={{ flex: 1 }}>
        <Screen>
          <View style={{ alignItems: "center", gap: 12, paddingTop: 72, paddingBottom: 16 }}>
            <Icon name={goal.pillar} size={88} color={t.dye[goal.pillar]} />
            <H1 style={{ textAlign: "center" }}>{party.finished ? "You did it" : "You made it"}</H1>
            <Text style={{ fontFamily: font.heading, fontSize: 21, lineHeight: 28, color: t.ink, textAlign: "center" }}>{party.finished ? goal.title : party.title}</Text>
            <Muted style={{ textAlign: "center" }}>{p.totals.days} day{p.totals.days === 1 ? "" : "s"} you turned up{p.totals.small ? `, ${p.totals.small} of them on the small one` : ""}. Kept as a moment in your Journal.</Muted>
          </View>
          {party.finished
            ? <Button title="Done" onPress={() => void finished()} />
            : p.state !== "plan" ? <Button title="Carry on" onPress={() => setParty(null)} />
            : <><Button title={`Plan the next stretch`} onPress={() => { setParty(null); setSheet("steps"); }} /><Button kind="ghost" title="Later today" onPress={() => setParty(null)} /></>}
        </Screen>
        <Confetti burst={1} />
      </View>
    );
  }

  return (
    <Screen header={<BackBar right={live ? <IconButton icon="dots-three-vertical" label="More for this goal" onPress={() => setMenu(true)} /> : null} />}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <Row gap={10}><Icon name={goal.pillar} size={22} color={t.pillar[goal.pillar]} /><Muted>{PILLAR_LABEL[goal.pillar]}{goal.due_date ? ` · by ${niceDay(goal.due_date, today)}` : ""}</Muted></Row>
      <H1 style={{ marginTop: -6 }}>{goal.title}</H1>
      {goal.why ? <Body color={t.muted}>“{goal.why}”</Body> : null}

      {live && !p.reminder ? (
        <Notice icon="bell" title="Its reminder is off" line="Nothing rings for this goal now. Your progress is kept." right={<Button small title="Turn on" busy={busy} onPress={() => void run(() => pathApi.restart(id))} />} />
      ) : null}
      {live ? <PathCard own path={p} today={today} onChange={setData} /> : <Notice icon={p.status === "done" ? "check-circle" : "wind"} title={p.status === "done" ? `Done${p.finishedOn ? `, ${niceDay(p.finishedOn, today)}` : ""}` : "Let go"} line={`${p.totals.days} days you turned up.`} />}

      <Numbers path={p} />

      {live ? (
        <Card style={{ gap: 12 }}>
          {p.state === "step" ? <H3>{spareLine(p, today)}</H3> : <H3>{p.totals.days} day{p.totals.days === 1 ? "" : "s"} you turned up</H3>}
          <DayStrip strip={p.strip} pillar={goal.pillar} />
          <Muted>The last two weeks, today at the end.</Muted>
        </Card>
      ) : null}

      <Row style={{ justifyContent: "space-between", marginTop: 8 }}><H2>The way there</H2>{live ? <Button small kind="ghost" icon="plus" title="Add" onPress={() => setEditing({ id: "", title: "", proof: "", due: goal.due_date ?? today, sessions: 6, steps: [], reached_on: null })} /> : null}</Row>
      <Card style={{ gap: 18, paddingVertical: 18 }}>
        <ProgressBar value={along(p)} color={t.dye[goal.pillar]} />
        <WayThere milestones={p.milestones} tracks={tracks} pillar={goal.pillar} today={today} currentId={p.currentId ?? "none"} onPress={live ? tapMilestone : undefined}>
          {m?.steps.length ? (
            <View style={{ gap: 6 }}>
              {m.steps.map((s) => <StepLine key={s.id} s={s} now={s.id === p.step?.id} pillar={goal.pillar} />)}
              {live ? (
                <Row gap={8} style={{ flexWrap: "wrap", marginTop: 4 }}>
                  <Button small kind="secondary" title="Edit steps" onPress={() => setSheet("steps")} />
                  {p.state === "step" ? <Button small kind="ghost" title="I'm already there" onPress={() => Alert.alert(m.title, "Is this true today? The steps left are skipped and the next stretch opens.", [{ text: "Not yet", style: "cancel" }, { text: "Yes, made it", onPress: () => void reached() }])} /> : null}
                </Row>
              ) : null}
            </View>
          ) : null}
        </WayThere>
      </Card>

      {list ? (
        <>
          <H2 style={{ marginTop: 8 }}>{`Your ${list.unit}`}</H2>
          <Card><Results path={p} today={today} live={live} onFinish={(item) => setFinishing({ item })} /></Card>
        </>
      ) : null}

      {p.history ? (
        <>
          <Row style={{ justifyContent: "space-between", marginTop: 8 }}><H2>Day by day</H2>{live && p.canLog ? <Button small kind="ghost" icon="plus" title="Log" onPress={() => setLogDay(today)} /> : null}</Row>
          <Card style={{ paddingVertical: 6 }}><History path={p} today={today} onCatchUp={live && p.canLog && p.state === "step" ? setLogDay : undefined} onEdit={live ? setLog : undefined} /></Card>
        </>
      ) : null}

      <H2 style={{ marginTop: 8 }}>What you locked in</H2>
      <Card style={{ gap: 14 }}>
        <Term label="When">{whenLine(p)}</Term>
        {p.small ? <Term label="On a bad day">{p.small}</Term> : null}
        {p.obstacle ? <Term label={`If ${p.obstacle.if}`}>I'll {p.obstacle.then}</Term> : null}
        {goal.measure ? <Term label="Done means">{goal.measure}</Term> : null}
        {p.byWorkout ? <Term label="Workouts">One in Magnus Health ticks the day's step</Term> : null}
        {live ? (
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            {p.state === "step" ? <Button small kind="secondary" title="Change the plan" onPress={() => setSheet("change")} /> : null}
            <Button small kind="ghost" icon="share-network" title={p.witness ? `Tell ${p.witness}` : "Tell someone"} onPress={() => void Share.share({ message: tellText(p, today) }).catch(() => {})} />
          </Row>
        ) : null}
        {p.changes.length ? (
          <><Divider />{p.changes.map((c, i) => <View key={i}><Muted>{niceDay(c.on, today)}. {c.line}{c.reason ? ` Because: ${c.reason}` : ""}</Muted></View>)}</>
        ) : null}
        <Muted>Locked in {niceDay(p.lockedOn, today)}</Muted>
      </Card>

      {sheet === "steps" && m ? <StepsSheet p={p} onClose={() => setSheet(null)} onSave={async (steps) => { if (await run(() => pathApi.steps(id, steps))) setSheet(null); }} saving={busy} /> : null}
      {sheet === "change" && p.options.length ? <ChangeSheet p={p} busy={busy} onClose={() => setSheet(null)} onPick={async (kind, reason) => { if (await run(() => pathApi.change(p, kind, reason))) setSheet(null); }}
        onKeep={async () => { if (await run(() => pathApi.keep(id))) setSheet(null); }} /> : null}
      {logDay ? <LogSheet path={p} today={today} day={logDay} onClose={() => setLogDay(null)} onChange={setData} /> : null}
      {finishing ? <FinishSheet path={p} today={today} item={finishing.item} onClose={() => setFinishing(null)} onChange={setData} /> : null}
      {log ? <EditLogSheet path={p} log={log} onClose={() => setLog(null)} onChange={setData} /> : null}
      {editing ? (
        <MilestoneSheet m={editing} tracks={tracks} goalPillar={goal.pillar} last={editing.id === p.milestones[p.milestones.length - 1]!.id} onClose={() => setEditing(null)}
          onSave={(x, ts) => saveMilestones(x.id ? p.milestones.map((y) => (y.id === x.id ? x : y)) : addMilestone(p.milestones, { ...x, id: newId().slice(0, 8) }), ts)}
          onRemove={editing.id && editing.id !== p.milestones[p.milestones.length - 1]!.id ? () => saveMilestones(p.milestones.filter((y) => y.id !== editing.id), tracks) : undefined}
          extra={editing.id && editing.side ? <Button kind="secondary" title="It's true now" onPress={() => { const x = editing.id; setEditing(null); void reached(x); }} /> : null} />
      ) : null}
      <MessageMenu visible={menu} onClose={() => setMenu(false)} preview={goal.title} actions={[
        { icon: "arrow-counter-clockwise", label: "Plan it again from scratch", run: () => router.push({ pathname: "/path/new", params: { goalId: id } }) },
        { icon: "check-circle", label: "The whole goal is done", run: () => Alert.alert("Done with this goal?", goal.title, [{ text: "Not yet", style: "cancel" }, { text: "It's done", onPress: () => void api.closeGoal(id, "done").then(() => { emit("today", "paths", "board"); setParty({ title: goal.title, finished: true }); }) }]) },
        { icon: "wind", label: "Let it go", run: () => Alert.alert("Let this goal go?", "Its daily step stops. It's logged as a decision, not a failure.", [{ text: "Keep it", style: "cancel" }, { text: "Let go", style: "destructive", onPress: () => void api.closeGoal(id, "dropped").then(() => { emit("today", "paths", "board"); router.back(); }) }]) },
      ]} />
    </Screen>
  );
}

function StepLine({ s, now, pillar }: { s: PStep; now: boolean; pillar: PathView["goal"]["pillar"] }) {
  const t = useTheme();
  const done = (s.done ?? 0) >= s.times;
  return (
    <Row gap={10} style={{ alignItems: "flex-start" }}>
      <View style={{ width: 18, height: 22, alignItems: "center", justifyContent: "center" }}>
        {done ? <Icon name="check" size={15} color={t.pillar[pillar]} /> : <View style={{ width: now ? 10 : 6, height: now ? 10 : 6, borderRadius: 5, backgroundColor: now ? t.dye[pillar] : t.line }} />}
      </View>
      <Text style={{ flex: 1, fontFamily: now ? font.bodySemi : font.body, fontSize: 15, lineHeight: 22, color: done ? t.muted : t.ink }}>{s.title}</Text>
      {s.times > 1 ? <Muted style={{ lineHeight: 22 }}>{Math.min(s.done ?? 0, s.times)}/{s.times}</Muted> : null}
    </Row>
  );
}

/** Steps to the milestone they're on: a new stretch comes drafted by Magnus, an old one opens as it is. */
function StepsSheet({ p, saving, onSave, onClose }: { p: PathView; saving: boolean; onSave: (s: PStep[]) => Promise<void>; onClose: () => void }) {
  const t = useTheme();
  const m = p.milestones.find((x) => x.id === p.currentId)!;
  const opening = !m.steps.length;
  const [steps, setSteps] = useState<PStep[] | null>(opening ? null : p.state === "check" ? [...m.steps, { id: newId().slice(0, 8), title: "", minutes: p.minutes ?? 25, times: 1 }] : m.steps);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  async function draft(change?: string) {
    setSteps(null); setError(null);
    try { setSteps((await pathApi.next(p.goal.id, change)).steps.map((s) => ({ ...s, id: newId().slice(0, 8) }))); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (opening) void draft(); }, []);
  return (
    <Sheet visible onClose={onClose} title={opening ? `Next: ${m.title}` : p.state === "check" ? "What's still missing?" : "Edit the steps"}>
      {error ? <><Muted>{error}</Muted><Button small title="Try again" onPress={() => void draft()} /></>
        : !steps ? <Row gap={12} style={{ paddingVertical: 24, justifyContent: "center" }}><ActivityIndicator color={t.ink} /><Body>Magnus is planning from how the last one went</Body></Row>
        : (
          <>
            {p.state === "check" ? <Muted>Add what it still needs. The date moves only if it has to.</Muted> : null}
            <StepsEditor steps={steps} onChange={setSteps} pillar={p.goal.pillar} fresh={opening} />
            {opening ? <Row gap={8} style={{ alignItems: "flex-end" }}><View style={{ flex: 1 }}><Field value={feedback} onChangeText={setFeedback} placeholder="Ask for changes" /></View><Button small kind="secondary" title="Redo" disabled={!feedback.trim()} onPress={() => { void draft(feedback); setFeedback(""); }} style={{ minHeight: 48 }} /></Row> : null}
            <Button title={opening ? "Lock these in" : "Save"} icon={opening ? "lock" : undefined} busy={saving} disabled={!steps.some((s) => s.title.trim() && (s.done ?? 0) < s.times)} onPress={() => void onSave(steps)} />
          </>
        )}
    </Sheet>
  );
}

/** Changing a locked plan: each way out says what it does to the date, and the reason is kept. */
function ChangeSheet({ p, busy, onPick, onKeep, onClose }: { p: PathView; busy: boolean; onPick: (k: ChangeKind, reason: string | null) => Promise<void>; onKeep: () => Promise<void>; onClose: () => void }) {
  const t = useTheme();
  const [kind, setKind] = useState<ChangeKind>(p.options[0]!.kind);
  const [reason, setReason] = useState("");
  return (
    <Sheet visible onClose={onClose} title={p.ask ? askTitle(p) : "Change the plan"}>
      <View style={{ gap: 8 }}>
        {p.options.map((o) => {
          const on = kind === o.kind;
          return (
            <Pressable key={o.kind} onPress={() => setKind(o.kind)} accessibilityRole="radio" accessibilityState={{ selected: on }}
              style={({ pressed }) => ({ borderRadius: 14, padding: 14, gap: 2, backgroundColor: on ? t.raised : t.surface, borderWidth: 2, borderColor: on ? t.ink : t.line, opacity: pressed ? 0.8 : 1 })}>
              <Text style={{ fontFamily: font.bodySemi, fontSize: 16, lineHeight: 22, color: t.ink }}>{o.title}</Text>
              <Muted>{o.line}</Muted>
            </Pressable>
          );
        })}
      </View>
      <Muted>What's behind it? Magnus plans the next stretch with this in mind.</Muted>
      <Row gap={8} style={{ flexWrap: "wrap" }}>{REASONS.map((r) => <Chip key={r} label={r} selected={reason === r} onPress={() => setReason(reason === r ? "" : r)} />)}</Row>
      <Field value={REASONS.includes(reason) ? "" : reason} onChangeText={setReason} placeholder="Or in your words" />
      <Button title="Change it" busy={busy} onPress={() => void onPick(kind, reason.trim() || null)} />
      {p.ask ? <Button kind="ghost" title="Keep the plan" disabled={busy} onPress={() => void onKeep()} /> : null}
    </Sheet>
  );
}
