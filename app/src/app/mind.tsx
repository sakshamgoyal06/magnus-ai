import { router } from "expo-router";
import React from "react";
import { RefreshControl } from "react-native";
import type { IconName } from "../components/Icon";
import { CloseRow, NO_WAY_BACK, SLIPPED, UndoBar, useCloseActions } from "../components/CloseRow";
import { ItemRow } from "../components/ItemRow";
import { BackBar, Body, Card, Few, H1, IconButton, Muted, Panel, Screen } from "../components/ui";
import { markDone } from "../lib/actions";
import { api } from "../lib/api";
import { backLabel } from "../lib/close";
import { useCached } from "../lib/hooks";
import { ymd } from "../lib/logic";
import type { Tone } from "../lib/theme";
import type { MindGroupKey, MindView } from "../lib/types";

/**
 * On my mind: everything open, grouped by when it comes back. If it's here, LifeOS is holding it
 * and it's not your job to remember it. Things with no way back say so, with one tap to give them one.
 */
const GROUP_TONE: Record<MindGroupKey, Tone> = {
  overdue: "alert", today: "time", week: "time", later: "time", person: "mind", waiting: "plain", someday: "wisdom", no_way_back: "wealth",
};
const GROUP_ICON: Record<MindGroupKey, IconName> = {
  overdue: "warning-circle", today: "sun", week: "calendar-dots", later: "bell", person: "users", waiting: "hourglass-medium", someday: "cloud", no_way_back: "question",
};

export default function OnMyMind() {
  const { data, loading, offline, refresh } = useCached<MindView>("mind", () => api.mind(), ["items", "week"]);
  const today = data?.today ?? ymd(new Date());
  const { last, decide, undo, isOpen } = useCloseActions(today);
  const groups = (data?.groups ?? []).map((g) => ({ ...g, items: g.items.filter(isOpen) })).filter((g) => g.items.length);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const loose = groups.find((g) => g.key === "no_way_back")?.items.length ?? 0;

  return (
    <Screen
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
      header={<BackBar right={<IconButton icon="magnifying-glass" label="Ask" onPress={() => router.push("/ask")} />} />}>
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
        <Panel key={g.key} tone={GROUP_TONE[g.key]} icon={GROUP_ICON[g.key]} title={g.title} line={g.line || null} right={String(g.items.length)}>
          <Few items={g.items} max={g.key === "overdue" || g.key === "no_way_back" ? 3 : 4}>
            {(i) => g.key === "overdue" || g.key === "no_way_back"
              ? <CloseRow key={i.id} item={i} choices={g.key === "overdue" ? SLIPPED : NO_WAY_BACK} onDecide={(it, c) => void decide(it, c)} />
              : (
                <ItemRow key={i.id} item={i} when={g.key !== "today"}
                  onCheck={["todo", "reminder", "follow_up", "shopping", "waiting_on"].includes(i.type) ? () => void markDone(i) : undefined}
                  right={g.key === "later" || g.key === "person" ? <Muted>{backLabel(i.back_on, today, i.back_with)}</Muted> : undefined} />
              )}
          </Few>
        </Panel>
      ))}

      {data && !total ? <Card><Body>Say anything into the bar and it lands here with a time to come back.</Body></Card> : null}
    </Screen>
  );
}
