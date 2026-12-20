import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { CloseRow, NO_WAY_BACK, SLIPPED, UndoBar, useCloseActions } from "../components/CloseRow";
import { ItemRow } from "../components/ItemRow";
import { Body, Card, H1, H2, Muted, Row, Screen } from "../components/ui";
import { markDone } from "../lib/actions";
import { api } from "../lib/api";
import { backLabel } from "../lib/close";
import { useCached } from "../lib/hooks";
import { ymd } from "../lib/logic";
import { useTheme } from "../lib/theme";
import type { MindView } from "../lib/types";

/**
 * On my mind: everything open, grouped by when it comes back. If it's here, LifeOS is holding it
 * and it's not your job to remember it. Things with no way back say so, with one tap to give them one.
 */
export default function OnMyMind() {
  const t = useTheme();
  const { data, loading, offline, refresh } = useCached<MindView>("mind", () => api.mind(), ["items", "week"]);
  const today = data?.today ?? ymd(new Date());
  const { last, decide, undo, isOpen } = useCloseActions(today);
  const groups = (data?.groups ?? []).map((g) => ({ ...g, items: g.items.filter(isOpen) })).filter((g) => g.items.length);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const loose = groups.find((g) => g.key === "no_way_back")?.items.length ?? 0;

  return (
    <Screen
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
      header={
        <Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
          <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
          <Pressable onPress={() => router.push("/ask")} hitSlop={12} accessibilityLabel="Ask"><Feather name="search" size={22} color={t.ink} /></Pressable>
        </Row>
      }>
      <H1>On my mind</H1>
      <Muted>
        {data
          ? total
            ? `${total} open thing${total === 1 ? "" : "s"}, each with a time to come back${loose ? `, except ${loose}` : ""}. If it's not here, you don't have to remember it.`
            : "Nothing open. Your head is clear."
          : offline ? "Offline. This will load when you're back online." : "Loading…"}
      </Muted>
      <UndoBar last={last} onUndo={() => void undo()} />

      {groups.map((g) => (
        <View key={g.key} style={{ gap: 6 }}>
          <Row style={{ justifyContent: "space-between" }}>
            <H2>{g.title}</H2>
            <Muted>{g.items.length}</Muted>
          </Row>
          {g.line ? <Muted>{g.line}</Muted> : null}
          <Card edge={g.key === "overdue" || g.key === "no_way_back" ? t.action : undefined}>
            {g.items.map((i) => g.key === "overdue" || g.key === "no_way_back"
              ? <CloseRow key={i.id} item={i} choices={g.key === "overdue" ? SLIPPED : NO_WAY_BACK} onDecide={(it, c) => void decide(it, c)} />
              : (
                <ItemRow key={i.id} item={i}
                  onCheck={["todo", "reminder", "follow_up", "shopping", "waiting_on"].includes(i.type) ? () => void markDone(i) : undefined}
                  right={g.key === "later" || g.key === "person" ? <Muted>{backLabel(i.back_on, today, i.back_with)}</Muted> : undefined} />
              ))}
          </Card>
        </View>
      ))}

      {data && !total ? <Card><Body>Say anything into the bar and it lands here with a time to come back.</Body></Card> : null}
    </Screen>
  );
}
