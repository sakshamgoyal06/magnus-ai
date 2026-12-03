import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable } from "react-native";
import { AboutFields, draftsFrom, notesFrom, PillarFields, type NoteDraft } from "../components/ProfileFields";
import { Body, Button, Card, H1, H3, Muted, PillarDot, Row, Screen } from "../components/ui";
import { api } from "../lib/api";
import { getKv, setKv } from "../lib/db";
import { PILLAR_LABEL, PILLARS, useTheme } from "../lib/theme";
import type { Goal, ProfileNote, ProfileTopic } from "../lib/types";

/** What Magnus knows about you: about you, and per pillar your goal, where you are, what matters. Magnus reads this before every reply. */
export default function About() {
  const t = useTheme();
  const [d, setD] = useState<Record<ProfileTopic, NoteDraft>>(() => draftsFrom(getKv<ProfileNote[]>("profile.notes") ?? []));
  const [goals, setGoals] = useState<Goal[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.profile().then(({ notes }) => { setKv("profile.notes", notes); setD(draftsFrom(notes)); }).catch(() => {});
    api.goals().then(({ goals: gs }) => setGoals(gs)).catch(() => {});
  }, []);

  const edit = (k: ProfileTopic) => (v: NoteDraft) => { setSaved(false); setD((cur) => ({ ...cur, [k]: v })); };

  async function save() {
    setSaving(true);
    try {
      const { notes } = await api.saveProfile(notesFrom(d));
      setKv("profile.notes", notes);
      setSaved(true);
    } catch (e) {
      Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  }

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}>
      <H1>What Magnus knows</H1>
      <Muted>Magnus reads this before every reply, so it can talk things through with you instead of guessing. Change it whenever life changes.</Muted>
      <Card><AboutFields value={d.about} onChange={edit("about")} /></Card>
      {PILLARS.map((p) => {
        const goal = goals.find((g) => g.pillar === p && g.status === "focus");
        return (
          <Card key={p} edge={t.pillar[p]}>
            <Row><PillarDot pillar={p} /><H3>{PILLAR_LABEL[p]}</H3></Row>
            <Pressable onPress={() => router.push("/goals")} accessibilityRole="button">
              <Muted>Goal</Muted>
              <Body>{goal ? goal.title : "No focus goal yet · set one"}</Body>
            </Pressable>
            <PillarFields pillar={p} value={d[p]} onChange={edit(p)} />
          </Card>
        );
      })}
      <Button title={saved ? "Saved" : "Save"} busy={saving} onPress={() => void save()} />
    </Screen>
  );
}
