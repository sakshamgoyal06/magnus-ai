import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { Icon } from "../components/Icon";
import { SetupWizard } from "../components/SetupWizard";
import { MessageMenu } from "../components/ChatParts";
import { BackBar, Button, H1, H3, IconButton, Mono, Muted, Notice, Panel, ProgressBar, Row, Screen } from "../components/ui";
import { api } from "../lib/api";
import { boardApi, type Board } from "../lib/board";
import { emit } from "../lib/bus";
import { along, spareLine, type PathView } from "../lib/path";
import { pathApi } from "../lib/pathApi";
import { openPath } from "../components/PathCard";
import { ymd } from "../lib/logic";
import { useCached } from "../lib/hooks";
import { font, PILLAR_LABEL, useTheme } from "../lib/theme";
import type { Goal, Season } from "../lib/types";

/** "2026-11-01" as "1 Nov 2026". */
function nice(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export default function Goals() {
  const t = useTheme();
  const { data, refresh } = useCached<{ goals: Goal[]; season: Season | null }>("goals", () => api.goals(), ["paths"]);
  const paths = useCached<{ paths: PathView[] }>("paths", () => pathApi.list(), ["paths"]);
  const board = useCached<Board>("board", () => boardApi.board(), ["board"]);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<Goal | null>(null);
  // The New Year journey opens from here any time; in Dec it plans next year.
  const nowD = new Date();
  const planYear = nowD.getMonth() === 11 && nowD.getDate() >= 15 ? nowD.getFullYear() + 1 : nowD.getFullYear();
  const header = <BackBar onBack={() => (editing ? setEditing(false) : router.back())} />;

  if (editing || (data && !data.season)) {
    return <Screen header={header}><SetupWizard onDone={() => { setEditing(false); void refresh(); emit("today"); }} onSkip={() => router.back()} /></Screen>;
  }

  const season = data?.season;
  const goals = data?.goals ?? [];
  const order = season?.pillar_order ?? ["wealth", "health", "wisdom", "joy"];

  const pathOf = (g: Goal) => paths.data?.paths.find((p) => p.goal.id === g.id) ?? null;
  const cardFor = (g: Goal) => board.data?.cards.find((c) => c.goal_id === g.id) ?? null;

  const bare = paths.data ? goals.filter((g) => g.status === "focus" && !pathOf(g)) : [];

  async function close(g: Goal, status: "done" | "dropped") {
    await api.closeGoal(g.id, status);
    void refresh(); emit("today", "board", "paths");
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
      <H1>Goals</H1>
      {season?.north_star ? (
        <Row gap={12} style={{ alignItems: "flex-start", marginBottom: 4 }}>
          <Icon name="quotes" size={22} color={t.muted} style={{ marginTop: 2 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: font.bodyMedium, fontSize: 18, lineHeight: 26, color: t.ink }}>{season.north_star}</Text>
            <Muted>This season, {nice(season.set_on)} to {nice(season.review_on)}</Muted>
          </View>
        </Row>
      ) : season ? <Muted>This season, {nice(season.set_on)} to {nice(season.review_on)}</Muted> : null}
      <Row gap={8}>
        <Button small icon="plus" title="New goal" onPress={() => router.push("/path/new")} />
        <Button small kind="secondary" icon="images" title="Board" onPress={() => router.push("/board")} />
        <Button small kind="secondary" icon="arrow-counter-clockwise" title="Redo season" onPress={() => setEditing(true)} />
      </Row>
      {bare.length ? (
        <Notice icon="list-checks" title={bare.length === 1 ? "One goal has no daily steps yet" : `${bare.length} goals have no daily steps yet`}
          line="See the milestones and steps Magnus suggests, and lock in the ones you like." onPress={() => router.push("/path/setup")} />
      ) : null}
      <Notice icon="repeat" title="Your normal week" line="Gym, reading, work hours: what your days are made of, and whether it fits." onPress={() => router.push("/routines")} />
      <Notice icon="confetti" title={`Plan ${planYear}`} line="Look back, choose your year's goals, and give each a bad-day minimum." onPress={() => router.push({ pathname: "/new-year", params: { force: "1" } })} />
      {order.map((p) => {
        const mine = goals.filter((g) => g.pillar === p && (g.status === "focus" || g.status === "waiting"));
        return (
          <Panel key={p} tone={p} icon={p} title={PILLAR_LABEL[p]}>
            {mine.length ? mine.map((g) => (
              <Row key={g.id} gap={4} style={{ alignItems: "flex-start" }}>
                <View style={{ flex: 1, gap: 4 }}>
                  <H3 color={g.status === "focus" ? undefined : t.muted}>{g.title}</H3>
                  <Muted>{[g.status === "focus" ? "In focus" : "Waiting its turn", g.measure].filter(Boolean).join(" · ")}</Muted>
                  {g.target ? (
                    <Row gap={10} style={{ marginTop: 4 }}>
                      <View style={{ flex: 1 }}><ProgressBar value={(g.current ?? 0) / g.target} color={t.dye[p]} /></View>
                      <Mono>{g.current ?? 0} of {g.target}{g.unit ? ` ${g.unit}` : ""}</Mono>
                    </Row>
                  ) : null}
                  {(() => {
                    const path = pathOf(g);
                    if (!path) return <Button small kind="secondary" title="Break it into daily steps" onPress={() => router.push({ pathname: "/path/new", params: { goalId: g.id } })} style={{ alignSelf: "flex-start", marginTop: 6 }} />;
                    const m = path.milestones.find((x) => x.id === path.currentId);
                    return (
                      <Pressable onPress={() => openPath(path)} accessibilityRole="button" accessibilityLabel={`The path to ${g.title}`} style={({ pressed }) => ({ gap: 6, paddingVertical: 6, opacity: pressed ? 0.6 : 1 })}>
                        {g.target ? null : <ProgressBar value={along(path)} color={t.dye[p]} />}
                        <Row gap={8}><Muted style={{ flex: 1 }}>{m ? `Next stop: ${m.title}. ${path.state === "step" ? `${spareLine(path, ymd(nowD))}.` : path.state === "check" ? "Did you make it?" : "Needs its steps."}` : null}</Muted><Icon name="caret-right" size={16} color={t.muted} /></Row>
                      </Pressable>
                    );
                  })()}
                </View>
                <IconButton icon="dots-three-vertical" label={`Options for ${g.title}`} onPress={() => setMenu(g)} style={{ marginRight: -12, marginTop: -8 }} />
              </Row>
            )) : <Muted>No goal here this season.</Muted>}
          </Panel>
        );
      })}
      <MessageMenu visible={!!menu} onClose={() => setMenu(null)} preview={menu?.title ?? ""} actions={menu ? [
        ...(menu.status !== "focus" ? [{ icon: "target" as const, label: "Make this the focus", run: () => void focus(menu) }] : []),
        cardFor(menu)
          ? { icon: "image", label: "See its picture", run: () => router.push({ pathname: "/board/[id]", params: { id: cardFor(menu)!.id } }) }
          : { icon: "image", label: "Add a picture", run: () => router.push({ pathname: "/board/add", params: { goalId: menu.id } }) },
        { icon: "check-circle", label: "Done", run: () => void close(menu, "done") },
        { icon: "wind", label: "Let it go", run: () => Alert.alert("Drop this goal?", "It's logged as a decision, not a failure.", [{ text: "Cancel" }, { text: "Drop", onPress: () => void close(menu, "dropped") }]) },
      ] : []} />
    </Screen>
  );
}
