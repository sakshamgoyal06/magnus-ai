import { router, useFocusEffect } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, View } from "react-native";
import { HoldButton, Term, WayThere } from "../../components/PathBits";
import { BackBar, Body, Button, Card, H1, H3, Muted, Panel, Row, Screen } from "../../components/ui";
import { emit, useTopic } from "../../lib/bus";
import { getKv, setKv } from "../../lib/db";
import { ymd } from "../../lib/logic";
import { draftFrom, fitLine, goalWords, niceDay, planWords, type PathDraft, type ToSetUp } from "../../lib/path";
import { keepView, pathApi } from "../../lib/pathApi";
import { describeDays, span } from "../../lib/rhythm";
import { newId } from "../../lib/sync";
import { useTheme } from "../../lib/theme";

const keyOf = (id: string) => `path.setup.${id}`;

/**
 * Goals from before get the same path as new ones: Magnus drafts milestones and the first steps for each, on the
 * days it already has. Nothing changes until one is locked in, and each can be opened and changed first.
 */
export default function SetUpGoals() {
  const t = useTheme();
  useTopic("paths");
  const today = ymd(new Date());
  const [goals, setGoals] = useState<ToSetUp[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, PathDraft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gone = useRef(false);

  const keep = (id: string, d: PathDraft) => { setKv(keyOf(id), d); setDrafts((x) => ({ ...x, [id]: d })); };
  async function draft(g: ToSetUp) {
    const id = g.goal.id;
    setErrors(({ [id]: _, ...rest }) => rest);
    const kept = getKv<PathDraft>(keyOf(id));
    // Drafted already, and the goal still says the same: no need to ask Magnus again.
    if (kept?.milestones.length && kept.title === g.goal.title) { setDrafts((x) => ({ ...x, [id]: kept })); return; }
    const d = draftFrom(g, newId(), today);
    try {
      const p = await pathApi.draft(d);
      const made: PathDraft = {
        ...d, milestones: p.milestones, fit: p.fit, week: p.week, by: p.by, small: p.small, obstacles: p.obstacles, obstacle: p.obstacles[0] ?? d.obstacle,
        tracks: p.tracks ?? [], byWorkout: !!p.byWorkout, measure: p.doneMeans ?? d.measure,
      };
      keep(id, { ...made, madeFrom: planWords(made) });
    } catch (e) { setErrors((x) => ({ ...x, [id]: e instanceof Error ? e.message : String(e) })); }
  }
  async function load() {
    setError(null);
    try {
      const { goals: all } = await pathApi.toSetUp();
      setGoals(all);
      // One after the other, so the first is ready to read while the rest are being written.
      for (const g of all) { if (gone.current) return; await draft(g); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); return () => { gone.current = true; }; }, []);

  const seen = useRef(false);
  // Back from changing one in full: if it was locked in there, it leaves this page.
  useFocusEffect(useCallback(() => {
    if (!seen.current) { seen.current = true; return; }
    pathApi.toSetUp().then(({ goals: now }) => setGoals((was) => was?.filter((g) => done.includes(g.goal.id) || now.some((n) => n.goal.id === g.goal.id)) ?? was)).catch(() => {});
  }, [done]));

  async function lock(id: string) {
    setBusy(id);
    try {
      const p = await pathApi.lock(drafts[id]!);
      keepView(p); setKv(keyOf(id), null);
      setDone((x) => [...x, id]);
      // That time is taken now: the others find another, before they're locked in.
      for (const g of goals ?? []) {
        const o = drafts[g.goal.id];
        if (!o || g.goal.id === id || done.includes(g.goal.id)) continue;
        const f = await pathApi.fit(o).catch(() => null);
        if (f) keep(g.goal.id, { ...o, milestones: f.milestones, fit: f.fit, week: f.week });
      }
      emit("today", "paths");
    } catch (e) { Alert.alert("That didn't lock", e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  /** The full journey, starting on this draft's milestones. */
  function change(id: string) {
    const d = drafts[id]!;
    setKv("path.draft", { ...d, stage: "way" }); setKv("path.draft.asked", goalWords(d)); setKv(keyOf(id), null);
    router.push({ pathname: "/path/new", params: { goalId: id } });
  }

  const left = goals?.filter((g) => !done.includes(g.goal.id)).length ?? 0;
  return (
    <Screen header={<BackBar />}>
      <H1>Your goals, step by step</H1>
      <Body color={t.muted}>Magnus breaks each one into milestones and a small step for your days. Read it, change what's off, then lock it in. Nothing changes before that.</Body>
      {error ? <Card style={{ gap: 12 }}><H3>That didn't load</H3><Muted>{error}</Muted><Button small title="Try again" onPress={() => void load()} style={{ alignSelf: "flex-start" }} /></Card> : null}
      {!goals && !error ? <ActivityIndicator color={t.muted} /> : null}
      {goals && !left ? (
        <Card style={{ gap: 12 }}><H3>{done.length ? "All locked in" : "Every goal in focus has its path"}</H3><Muted>Your steps are on Today, on the days you work on them.</Muted><Button small title="See Today" onPress={() => router.navigate("/today")} style={{ alignSelf: "flex-start" }} /></Card>
      ) : null}
      {goals?.map((g) => {
        const id = g.goal.id, { pillar } = g.goal, d = drafts[id];
        if (done.includes(id)) return <Panel key={id} tone={pillar} icon={pillar} title={g.goal.title} right={<Button small kind="secondary" title="Open" onPress={() => router.push({ pathname: "/path/[id]", params: { id } })} />}><Muted>Locked in.</Muted></Panel>;
        const first = d?.milestones[0]?.steps[0];
        return (
          <Panel key={id} tone={pillar} icon={pillar} title={g.goal.title}>
            {errors[id] ? <Row gap={12}><Muted style={{ flex: 1 }}>{errors[id]}</Muted><Button small title="Try again" onPress={() => void draft(g)} /></Row>
              : !d ? <Row gap={12} style={{ paddingVertical: 14 }}><ActivityIndicator color={t.ink} /><Muted>Magnus is working out the way there</Muted></Row>
              : (
                <View style={{ gap: 14 }}>
                  {d.measure ? <Term label="Done means">{d.measure}</Term> : null}
                  <WayThere milestones={d.milestones} tracks={d.tracks} pillar={pillar} today={today} />
                  <Term label="Your days">{describeDays(d.days)}, {span(d.minutes)}{d.week ? `, at ${d.week.time}` : ""}</Term>
                  {first ? <Term label="The first step">{first.title}</Term> : null}
                  {d.fit && d.due ? <Muted>{d.fit.fits ? `Done around ${niceDay(d.fit.lands, today)}.` : fitLine(d.fit, d.due, today)}</Muted> : null}
                  {d.by === "built_in" ? <Muted>Magnus couldn't be reached, so this is a simple plan. Change it, or try again later.</Muted> : null}
                  <HoldButton title="Hold to lock it in" holding="Keep holding" pillar={pillar} busy={busy === id} disabled={!!busy && busy !== id} onDone={() => void lock(id)} />
                  <Button kind="secondary" title="Change it first" disabled={!!busy} onPress={() => change(id)} />
                </View>
              )}
          </Panel>
        );
      })}
    </Screen>
  );
}
