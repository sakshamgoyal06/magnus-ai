import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { ItemRow } from "./ItemRow";
import { UnsortedTray } from "./UnsortedTray";
import { Body, Button, Card, Few, Muted, Notice, Panel, Row, TapRow } from "./ui";
import type { IconName } from "./Icon";
import { dropItem, editItem, markDone, moveToSomeday, reopenItem } from "../lib/actions";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { addDaysYmd, pushToDay, ymd } from "../lib/logic";
import { scheduleReminder } from "../lib/notify";
import type { Tone } from "../lib/theme";
import type { Item, Today, Week } from "../lib/types";

type Choice = "done" | "tomorrow" | "next_week" | "drop" | "someday" | "keep";
const SAID: Record<Choice, string> = {
  done: "Done", tomorrow: "Moved to tomorrow", next_week: "Moved to next week", drop: "Let go", someday: "Moved to Someday", keep: "Kept",
};
const TAP: Record<Choice, [IconName, string]> = {
  done: ["check", "Done"], tomorrow: ["sun", "Tomorrow"], next_week: ["calendar-dots", "Next week"], drop: ["wind", "Let go"],
  someday: ["hourglass-medium", "Someday"], keep: ["thumbs-up", "Keep"],
};

/**
 * What's still open, one tap each, Undo on the last one: what slipped, what Magnus wasn't sure where to
 * file, in the evening what's still open today, and on Sundays the week's leftovers. Shared by Catch up
 * and Close the day. `day` is the day being cleared; `onLeft` says how many are left (null while loading).
 * Close the day passes `open`, what was open on the day being closed (null while loading): after midnight, what's due
 * today belongs to the next close. Done counts for `day`.
 */
export function LooseEnds({ day: today, evening, open: openThatDay, onLeft }: { day: string; evening: boolean; open?: Item[] | null; onLeft?: (left: number | null) => void }) {
  const { data } = useCached<Today>("today", () => api.today(), ["today"]);
  const week = useCached<Week>("week", () => api.week(), ["items", "week"]);
  const unsorted = useCached<{ items: Item[] }>("unsorted", () => api.unsorted(), ["items", "today"]);
  const [handled, setHandled] = useState<Record<string, Choice>>({});
  const [last, setLast] = useState<{ item: Item; choice: Choice } | null>(null);
  const [y, m, d] = today.split("-").map(Number);
  const sunday = new Date(y!, m! - 1, d!).getDay() === 0;

  const open = (i: Item) => !handled[i.id];
  const over = today < ymd(new Date());
  const dueOn = (i: Item) => (i.remind_at ? ymd(new Date(i.remind_at)) : i.due_date) ?? today;
  const due = openThatDay === undefined ? data?.due ?? [] : openThatDay ?? [];
  const thatDay = new Set((openThatDay ?? []).map((i) => i.id));
  const slipped = (data?.overdue ?? []).filter((i) => open(i) && !thatDay.has(i.id) && (openThatDay === undefined || dueOn(i) < today));
  const seen = new Set(slipped.map((i) => i.id));
  const stillOpen = evening ? due.filter((i) => open(i) && !seen.has(i.id) && i.status !== "done") : [];
  stillOpen.forEach((i) => seen.add(i.id));
  // Sundays: the week's leftovers, a few of each so it stays a five-minute job.
  const moved = sunday ? (week.data?.moved ?? []).filter((i) => open(i) && !seen.has(i.id)).slice(0, 3) : [];
  moved.forEach((i) => seen.add(i.id));
  const waiting = sunday ? (week.data?.waiting ?? []).filter((i) => open(i) && !seen.has(i.id)).slice(0, 3) : [];
  const someday = sunday ? (week.data?.someday ?? []).filter((i) => open(i) && !seen.has(i.id)).slice(0, 3) : [];
  const loaded = !!data && openThatDay !== null;
  const left = slipped.length + stillOpen.length + moved.length + waiting.length + someday.length + (unsorted.data?.items.length ?? 0);
  useEffect(() => { onLeft?.(loaded ? left : null); }, [loaded, left]);

  async function decide(item: Item, choice: Choice) {
    setHandled((h) => ({ ...h, [item.id]: choice }));
    setLast({ item, choice });
    if (choice === "done") await markDone(item, undefined, undefined, today);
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
    if (choice === "done") await reopenItem(item.id, today);
    else if (choice === "drop") await reopenItem(item.id);
    else if (choice === "someday") await moveToSomeday(item.id, false);
    else if (choice !== "keep") await editItem(item.id, { dueDate: item.due_date, remindAt: item.remind_at });
  }

  const buttons = (i: Item, set: Choice[]) => (
    <View style={{ paddingBottom: 10 }}>
      <TapRow taps={set.map((c) => ({ icon: TAP[c][0], label: TAP[c][1], a11y: `${TAP[c][1]}: ${i.title}`, onPress: () => void decide(i, c) }))} />
    </View>
  );

  const section = (tone: Tone, icon: IconName, title: string, items: Item[], set: Choice[], line?: string) => items.length ? (
    <Panel tone={tone} icon={icon} title={title} line={line} right={String(items.length)}>
      <Few items={items} max={4}>{(i) => <View key={i.id} style={{ gap: 4 }}><ItemRow item={i} />{buttons(i, set)}</View>}</Few>
    </Panel>
  ) : null;

  return (
    <>
      {last ? (
        <Card>
          <Row style={{ justifyContent: "space-between" }}>
            <Body style={{ flex: 1 }} numberOfLines={1}>{SAID[last.choice]}: {last.item.title}</Body>
            {last.choice !== "keep" ? <Button small kind="ghost" title="Undo" onPress={() => void undo()} /> : null}
          </Row>
        </Card>
      ) : null}

      {sunday ? (
        <Notice icon="broom" title="Sunday sweep, 5 minutes" line="The whole week: what's open, what's coming back, and anything else on your mind." onPress={() => router.push("/sweep")} />
      ) : null}
      {section("alert", "tray", "Slipped", slipped, ["done", "tomorrow", "next_week", "drop"])}
      {section("time", "sun", over ? `Still open from ${new Date(`${today}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long" })}` : "Still open today", stillOpen.filter((i) => dueOn(i) <= today), ["done", "tomorrow", "someday"])}
      {/* A routine whose reminder has moved on by itself: its next time is set, so the only question is whether it got done. */}
      {section("plain", "check", "Did you get to these?", stillOpen.filter((i) => dueOn(i) > today), ["done"])}
      <UnsortedTray />
      {section("plain", "calendar-dots", "Moved 3+ times", moved, ["keep", "someday", "drop"], "Still want these? Someday is fine.")}
      {section("plain", "hourglass-medium", "Waiting on", waiting, ["done", "keep"], "Did they get back to you?")}
      {section("wisdom", "cloud", "From Someday", someday, ["tomorrow", "keep", "drop"])}

      {!loaded ? <Muted>Loading…</Muted> : null}
    </>
  );
}
