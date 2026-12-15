import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { ItemRow } from "../components/ItemRow";
import { Body, Button, Card, H1, Muted, Row, Screen } from "../components/ui";
import { dropItem, editItem, markDone, reopenItem } from "../lib/actions";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { addDaysYmd, pushToDay, ymd } from "../lib/logic";
import { scheduleReminder } from "../lib/notify";
import { useTheme } from "../lib/theme";
import type { Item, Today } from "../lib/types";

type Choice = "done" | "tomorrow" | "next_week" | "drop";
const SAID: Record<Choice, string> = { done: "Done", tomorrow: "Moved to tomorrow", next_week: "Moved to next week", drop: "Let go" };

/**
 * Catch up: everything that slipped past its day, one tap each. Done, Tomorrow, Next week or
 * Let go, with Undo on the last one. Nothing is judged; the point is an empty list.
 */
export default function CatchUp() {
  const t = useTheme();
  const { data } = useCached<Today>("today", () => api.today(), ["today"]);
  const [handled, setHandled] = useState<Record<string, Choice>>({});
  const [last, setLast] = useState<{ item: Item; choice: Choice } | null>(null);
  const today = ymd(new Date());
  const left = (data?.overdue ?? []).filter((i) => !handled[i.id]);

  async function decide(item: Item, choice: Choice) {
    setHandled((h) => ({ ...h, [item.id]: choice }));
    setLast({ item, choice });
    if (choice === "done") await markDone(item);
    else if (choice === "drop") await dropItem(item.id, "let go at catch up");
    else {
      const patch = pushToDay(item, addDaysYmd(today, choice === "tomorrow" ? 1 : 7));
      await editItem(item.id, patch);
      if (patch.remindAt) void scheduleReminder({ ...item, remind_at: patch.remindAt });
    }
  }

  async function undo() {
    if (!last) return;
    const { item, choice } = last;
    setLast(null);
    setHandled((h) => { const n = { ...h }; delete n[item.id]; return n; });
    if (choice === "done" || choice === "drop") await reopenItem(item.id);
    else await editItem(item.id, { dueDate: item.due_date, remindAt: item.remind_at });
  }

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}>
      <H1>Catch up</H1>
      <Muted>These slipped past their day. One tap each, and they're off your mind.</Muted>
      {last ? (
        <Card>
          <Row style={{ justifyContent: "space-between" }}>
            <Body style={{ flex: 1 }} numberOfLines={1}>{SAID[last.choice]}: {last.item.title}</Body>
            <Button small kind="ghost" title="Undo" onPress={() => void undo()} />
          </Row>
        </Card>
      ) : null}
      <Card>
        {left.length ? left.map((i) => (
          <View key={i.id} style={{ gap: 4 }}>
            <ItemRow item={i} />
            <Row gap={6} style={{ paddingBottom: 8, flexWrap: "wrap" }}>
              <Button small kind="secondary" title="Done" onPress={() => void decide(i, "done")} />
              <Button small kind="secondary" title="Tomorrow" onPress={() => void decide(i, "tomorrow")} />
              <Button small kind="secondary" title="Next week" onPress={() => void decide(i, "next_week")} />
              <Button small kind="ghost" title="Let go" onPress={() => void decide(i, "drop")} />
            </Row>
          </View>
        )) : <Body>{data ? "All caught up. Nothing is waiting on you." : "Loading…"}</Body>}
      </Card>
      {!left.length && data ? <Button title="Back to today" onPress={() => router.back()} /> : null}
    </Screen>
  );
}
