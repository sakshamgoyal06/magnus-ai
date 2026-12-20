import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { SetupWizard } from "../components/SetupWizard";
import { Body, Button, Card, H1, H2, Label, Muted, PillarDot, Row, Screen } from "../components/ui";
import { api } from "../lib/api";
import { boardApi, type Board } from "../lib/board";
import { emit } from "../lib/bus";
import { useCached } from "../lib/hooks";
import { PILLAR_LABEL, useTheme } from "../lib/theme";
import type { Goal, Season } from "../lib/types";

export default function Goals() {
  const t = useTheme();
  const { data, refresh } = useCached<{ goals: Goal[]; season: Season | null }>("goals", () => api.goals());
  const board = useCached<Board>("board", () => boardApi.board(), ["board"]);
  const [editing, setEditing] = useState(false);
  // The New Year journey opens from here any time; in Dec it plans next year.
  const nowD = new Date();
  const planYear = nowD.getMonth() === 11 && nowD.getDate() >= 15 ? nowD.getFullYear() + 1 : nowD.getFullYear();
  const header = <Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => (editing ? setEditing(false) : router.back())} hitSlop={12}><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>;

  if (editing || (data && !data.season)) {
    return <Screen header={header}><SetupWizard onDone={() => { setEditing(false); void refresh(); emit("today"); }} onSkip={() => router.back()} /></Screen>;
  }

  const season = data?.season;
  const goals = data?.goals ?? [];
  const order = season?.pillar_order ?? ["wealth", "health", "wisdom", "joy"];

  const cardFor = (g: Goal) => board.data?.cards.find((c) => c.goal_id === g.id) ?? null;

  async function close(g: Goal, status: "done" | "dropped") {
    await api.closeGoal(g.id, status);
    void refresh(); emit("today", "board");
    // A goal with a picture on the Board gets its Came true moment.
    const card = status === "done" ? cardFor(g) : null;
    if (card) router.push({ pathname: "/board/[id]", params: { id: card.id, ask: "came_true" } });
  }
  async function focus(g: Goal) {
    await api.focusGoal(g.id);
    void refresh(); emit("today");
  }

  return (
    <Screen header={header}>
      <Row style={{ justifyContent: "space-between" }}>
        <H1>Goals</H1>
        <Row gap={8}>
          <Button small title="Board" onPress={() => router.push("/board")} />
          <Button small kind="secondary" title="Redo season" onPress={() => setEditing(true)} />
        </Row>
      </Row>
      <Card edge={t.action} onPress={() => router.push({ pathname: "/new-year", params: { force: "1" } })}>
        <Row>
          <View style={{ flex: 1, gap: 2 }}>
            <Label color={t.action}>✦ Plan {planYear}</Label>
            <Body>Look back, choose your year's goals, break them into steady actions with a bad-day minimum.</Body>
          </View>
          <Feather name="arrow-right" size={20} color={t.ink} />
        </Row>
      </Card>
      {season?.north_star ? <Body style={{ fontStyle: "italic", color: t.muted }}>“{season.north_star}”</Body> : null}
      {season ? <Muted>Season {season.set_on} → review {season.review_on}</Muted> : null}
      {order.map((p) => {
        const mine = goals.filter((g) => g.pillar === p && (g.status === "focus" || g.status === "waiting"));
        return (
          <View key={p} style={{ gap: 6 }}>
            <Row><PillarDot pillar={p} /><H2>{PILLAR_LABEL[p]}</H2></Row>
            <Card edge={t.pillar[p]}>
              {mine.length ? mine.map((g) => (
                <View key={g.id} style={{ gap: 4, paddingVertical: 4 }}>
                  <Row>
                    <Body style={{ flex: 1, fontWeight: g.status === "focus" ? "600" : "400" }}>{g.title}</Body>
                    {g.status === "focus" ? <Label>Focus</Label> : null}
                  </Row>
                  {g.measure ? <Muted>{g.measure}</Muted> : null}
                  <Row gap={8} style={{ flexWrap: "wrap" }}>
                    {g.status !== "focus" ? <Button small kind="secondary" title="Make focus" onPress={() => void focus(g)} /> : null}
                    {cardFor(g)
                      ? <Button small kind="ghost" title="Picture" onPress={() => router.push({ pathname: "/board/[id]", params: { id: cardFor(g)!.id } })} />
                      : <Button small kind="ghost" title="Add picture" onPress={() => router.push({ pathname: "/board/add", params: { goalId: g.id } })} />}
                    <Button small kind="ghost" title="Done" onPress={() => void close(g, "done")} />
                    <Button small kind="ghost" title="Drop" onPress={() => Alert.alert("Drop this goal?", "It's logged as a decision, not a failure.", [{ text: "Cancel" }, { text: "Drop", onPress: () => void close(g, "dropped") }])} />
                  </Row>
                </View>
              )) : <Muted>No goal here this season.</Muted>}
            </Card>
          </View>
        );
      })}
    </Screen>
  );
}
