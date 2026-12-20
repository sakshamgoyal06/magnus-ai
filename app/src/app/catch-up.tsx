import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { ItemRow } from "../components/ItemRow";
import { JournalCandidates } from "../components/JournalCandidates";
import { UnsortedTray } from "../components/UnsortedTray";
import { Body, Button, Card, H1, H2, Muted, Row, Screen } from "../components/ui";
import { dropItem, editItem, markDone, moveToSomeday, reopenItem } from "../lib/actions";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { addDaysYmd, pushToDay, ymd } from "../lib/logic";
import { scheduleReminder } from "../lib/notify";
import { useTheme } from "../lib/theme";
import type { Item, Today, Week } from "../lib/types";

type Choice = "done" | "tomorrow" | "next_week" | "drop" | "someday" | "keep";
const SAID: Record<Choice, string> = {
  done: "Done", tomorrow: "Moved to tomorrow", next_week: "Moved to next week", drop: "Let go", someday: "Moved to Someday", keep: "Kept",
};

/** From this hour the screen is "Close the day" and also offers what's still open today. */
const EVENING = 18;

/**
 * Close the day (Catch up in the morning): one place to empty your head. What slipped, what's still
 * open today, what Magnus wasn't sure where to file, feelings worth keeping, and on Sundays the
 * week's leftovers. One tap each, Undo on the last one. Nothing is judged; the point is an empty list.
 * Replaces the 2-minute shutdown and the Sunday review.
 */
export default function CloseTheDay() {
  const t = useTheme();
  const now = new Date();
  const { data } = useCached<Today>("today", () => api.today(), ["today"]);
  const week = useCached<Week>("week", () => api.week(), ["items", "week"]);
  const [handled, setHandled] = useState<Record<string, Choice>>({});
  const [last, setLast] = useState<{ item: Item; choice: Choice } | null>(null);
  const today = ymd(now);
  const evening = now.getHours() >= EVENING;
  const sunday = now.getDay() === 0;

  const open = (i: Item) => !handled[i.id];
  const slipped = (data?.overdue ?? []).filter(open);
  const seen = new Set(slipped.map((i) => i.id));
  const stillOpen = evening ? (data?.due ?? []).filter((i) => open(i) && !seen.has(i.id) && i.status !== "done") : [];
  stillOpen.forEach((i) => seen.add(i.id));
  // Sundays: the week's leftovers, a few of each so it stays a five-minute job.
  const moved = sunday ? (week.data?.moved ?? []).filter((i) => open(i) && !seen.has(i.id)).slice(0, 3) : [];
  moved.forEach((i) => seen.add(i.id));
  const waiting = sunday ? (week.data?.waiting ?? []).filter((i) => open(i) && !seen.has(i.id)).slice(0, 3) : [];
  const someday = sunday ? (week.data?.someday ?? []).filter((i) => open(i) && !seen.has(i.id)).slice(0, 3) : [];
  const left = slipped.length + stillOpen.length + moved.length + waiting.length + someday.length;
  const tomorrowFirst = (week.data?.coming ?? []).find((i) => (i.due_date ?? (i.remind_at ? ymd(new Date(i.remind_at)) : null)) === addDaysYmd(today, 1));

  async function decide(item: Item, choice: Choice) {
    setHandled((h) => ({ ...h, [item.id]: choice }));
    setLast({ item, choice });
    if (choice === "done") await markDone(item);
    else if (choice === "drop") await dropItem(item.id, "let go at close the day");
    else if (choice === "someday") await moveToSomeday(item.id);
    else if (choice === "keep") return;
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
    else if (choice === "someday") await moveToSomeday(item.id, false);
    else if (choice !== "keep") await editItem(item.id, { dueDate: item.due_date, remindAt: item.remind_at });
  }

  const buttons = (i: Item, set: Choice[]) => (
    <Row gap={6} style={{ paddingBottom: 8, flexWrap: "wrap" }}>
      {set.map((c) => (
        <Button key={c} small kind={c === "drop" ? "ghost" : "secondary"}
          title={{ done: "Done", tomorrow: "Tomorrow", next_week: "Next week", drop: "Let go", someday: "Someday", keep: "Keep" }[c]}
          onPress={() => void decide(i, c)} />
      ))}
    </Row>
  );

  const section = (title: string, items: Item[], set: Choice[], line?: string) => items.length ? (
    <View style={{ gap: 6 }}>
      <H2>{title}</H2>
      {line ? <Muted>{line}</Muted> : null}
      <Card>
        {items.map((i) => <View key={i.id} style={{ gap: 4 }}><ItemRow item={i} />{buttons(i, set)}</View>)}
      </Card>
    </View>
  ) : null;

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}>
      <H1>{evening ? "Close the day" : "Catch up"}</H1>
      <Muted>One tap each, and they're off your mind.</Muted>
      {last ? (
        <Card>
          <Row style={{ justifyContent: "space-between" }}>
            <Body style={{ flex: 1 }} numberOfLines={1}>{SAID[last.choice]}: {last.item.title}</Body>
            {last.choice !== "keep" ? <Button small kind="ghost" title="Undo" onPress={() => void undo()} /> : null}
          </Row>
        </Card>
      ) : null}

      {sunday ? (
        <Card edge={t.action} onPress={() => router.push("/sweep")}>
          <Row>
            <View style={{ flex: 1, gap: 2 }}>
              <Body>Sunday sweep, 5 minutes</Body>
              <Muted>The whole week: what's open, what's coming back, and anything else on your mind.</Muted>
            </View>
            <Feather name="chevron-right" size={18} color={t.ink} />
          </Row>
        </Card>
      ) : null}
      {section("Slipped", slipped, ["done", "tomorrow", "next_week", "drop"])}
      {section("Still open today", stillOpen, ["done", "tomorrow", "someday"])}
      <UnsortedTray />
      <JournalCandidates />
      {section("Moved 3+ times", moved, ["keep", "someday", "drop"], "Still want these? Someday is fine.")}
      {section("Waiting on", waiting, ["done", "keep"], "Did they get back to you?")}
      {section("From Someday", someday, ["tomorrow", "keep", "drop"])}

      {!left && data ? (
        <Card>
          <Body>That's it. Nothing is waiting on you.</Body>
          {tomorrowFirst ? <Muted>Tomorrow starts with: {tomorrowFirst.title}</Muted> : null}
        </Card>
      ) : null}
      {!data ? <Muted>Loading…</Muted> : null}
      {sunday ? <Button small kind="ghost" title="Look at this week's money" onPress={() => router.push("/spends")} /> : null}
      {!left && data ? <Button title="Done" onPress={() => router.back()} /> : null}
    </Screen>
  );
}
