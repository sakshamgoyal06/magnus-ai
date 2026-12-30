import { router } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable } from "react-native";
import { Tile } from "../components/Icon";
import { AboutFields, draftsFrom, notesFrom, PillarFields, type NoteDraft } from "../components/ProfileFields";
import { BackBar, Body, Card, H1, H3, Muted, Row, Screen } from "../components/ui";
import { api } from "../lib/api";
import { getKv, setKv, waitingText } from "../lib/db";
import { saveText } from "../lib/sync";
import { PILLAR_LABEL, PILLARS } from "../lib/theme";
import { useAutosave } from "../lib/useAutosave";
import type { Goal, ProfileNote, ProfileTopic } from "../lib/types";

type Part = keyof NoteDraft;
const PARTS: Part[] = ["now_text", "matters", "know"];
const TOPICS: ProfileTopic[] = ["about", ...PILLARS];
const keyOf = (topic: ProfileTopic) => `profile:${topic}`;

/** The stored notes with what's still waiting to be sent from this phone on top. */
function current(notes: ProfileNote[]): Record<ProfileTopic, NoteDraft> {
  const d = draftsFrom(notes);
  for (const w of waitingText()) {
    if (w.op.key.startsWith("profile:")) for (const n of (w.op.json as { notes: ProfileNote[] }).notes) d[n.topic] = draftsFrom([n])[n.topic];
  }
  return d;
}

/** What Magnus knows about you: about you, and per pillar your goal, where you are, what matters. Magnus reads this before every reply. */
export default function About() {
  // Null until the notes were read once: typing into blank boxes would save over what's there.
  const [notes, setNotes] = useState<ProfileNote[] | null>(() => getKv<ProfileNote[]>("profile.notes"));
  const [failed, setFailed] = useState(false);
  const d = useMemo(() => current(notes ?? []), [notes]);
  const [goals, setGoals] = useState<Goal[]>([]);

  useEffect(() => {
    api.profile().then((r) => { setKv("profile.notes", r.notes); setNotes(r.notes); }).catch(() => setFailed(true));
    api.goals().then(({ goals: gs }) => setGoals(gs)).catch(() => {});
  }, []);

  // Every box saves itself. A topic is sent whole, and only the topics that changed.
  const words = useAutosave(Object.fromEntries(TOPICS.flatMap((k) => PARTS.map((x) => [`${k}.${x}`, d[k][x]]))) as Record<string, string>, async (w) => {
    const touched = [...new Set(Object.keys(w).map((k) => k.split(".")[0] as ProfileTopic))];
    const mine = notesFrom(Object.fromEntries(touched.map((k) => [k, { ...shown(k), ...Object.fromEntries(PARTS.flatMap((x) => (w[`${k}.${x}`] !== undefined ? [[x, w[`${k}.${x}`]]] : []))) }])) as Record<ProfileTopic, NoteDraft>);
    const at = new Date().toISOString();
    const next = [...(getKv<ProfileNote[]>("profile.notes") ?? []).filter((n) => !touched.includes(n.topic)), ...mine.map((n) => ({ ...n, updated_at: at }))];
    setKv("profile.notes", next); setNotes(next);
    await Promise.all(mine.map((n) => saveText("/v1/profile", { notes: [n] }, { method: "PUT", key: keyOf(n.topic) })));
  });
  function shown(k: ProfileTopic): NoteDraft { return { now_text: words.value[`${k}.now_text`]!, matters: words.value[`${k}.matters`]!, know: words.value[`${k}.know`]! }; }
  const edit = (k: ProfileTopic) => (v: NoteDraft) => {
    const was = shown(k);
    words.set(Object.fromEntries(PARTS.filter((x) => v[x] !== was[x]).map((x) => [`${k}.${x}`, v[x]])));
  };

  if (!notes) return <Screen header={<BackBar />}><H1>What Magnus knows</H1><Muted>{failed ? "Couldn't read this. Check your connection and open it again." : "Loading…"}</Muted></Screen>;

  return (
    <Screen header={<BackBar />}>
      <H1>What Magnus knows</H1>
      <Muted>Magnus reads this before every reply, so it can talk things through with you instead of guessing. Change it whenever life changes.</Muted>
      <Muted>{words.hint}</Muted>
      <Card><AboutFields value={shown("about")} onChange={edit("about")} /></Card>
      {PILLARS.map((p) => {
        const goal = goals.find((g) => g.pillar === p && g.status === "focus");
        return (
          <Card key={p}>
            <Row gap={12}><Tile name={p} pillar={p} kind="solid" size={40} /><H3>{PILLAR_LABEL[p]}</H3></Row>
            <Pressable onPress={() => router.push("/goals")} accessibilityRole="button">
              <Muted>Goal</Muted>
              <Body>{goal ? goal.title : "No focus goal yet · set one"}</Body>
            </Pressable>
            <PillarFields pillar={p} value={shown(p)} onChange={edit(p)} />
          </Card>
        );
      })}
    </Screen>
  );
}
