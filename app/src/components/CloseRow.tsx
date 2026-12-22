import React, { useState } from "react";
import { View } from "react-native";
import { dropItem, editItem, markDone, moveToSomeday, reopenItem } from "../lib/actions";
import { emit } from "../lib/bus";
import { WHEN_LABEL, whenDay, type WhenChoice } from "../lib/close";
import { pushToDay } from "../lib/logic";
import { scheduleReminder } from "../lib/notify";
import type { Item } from "../lib/types";
import type { IconName } from "./Icon";
import { ItemRow } from "./ItemRow";
import { Body, Button, Card, Row, TapRow } from "./ui";

/** One tap on something open: finish it, give it a day, park it, or let it go. */
export type CloseChoice = "done" | "drop" | WhenChoice;

const SAID: Record<CloseChoice, string> = {
  done: "Done", drop: "Let go", someday: "Moved to Someday",
  tomorrow: "Back tomorrow", weekend: "Back at the weekend", next_week: "Back next week",
};
const BUTTON: Record<CloseChoice, string> = { done: "Done", drop: "Let go", ...WHEN_LABEL };

const CHOICE_ICON: Record<CloseChoice, IconName> = {
  done: "check", drop: "wind", tomorrow: "sun", weekend: "coffee", next_week: "calendar-dots", someday: "hourglass-medium",
};

/** The taps for slipped things, and for things with no way back. */
export const SLIPPED: CloseChoice[] = ["done", "tomorrow", "next_week", "drop"];
export const NO_WAY_BACK: CloseChoice[] = ["tomorrow", "weekend", "next_week", "someday", "drop"];

/**
 * Decisions on open things with Undo on the last one, shared by On my mind and the Sunday sweep.
 * Optimistic: a handled row disappears at once; the change is queued if offline.
 */
export function useCloseActions(today: string) {
  const [handled, setHandled] = useState<Record<string, CloseChoice>>({});
  const [last, setLast] = useState<{ item: Item; choice: CloseChoice } | null>(null);

  async function decide(item: Item, choice: CloseChoice) {
    setHandled((h) => ({ ...h, [item.id]: choice }));
    setLast({ item, choice });
    if (choice === "done") await markDone(item);
    else if (choice === "drop") await dropItem(item.id, "let go in the weekly close");
    else if (choice === "someday") await moveToSomeday(item.id);
    else {
      const day = whenDay(choice, today)!;
      const patch = { ...pushToDay(item, day), ...(item.someday ? { someday: false } : null) };
      await editItem(item.id, patch);
      if (patch.remindAt) void scheduleReminder({ ...item, remind_at: patch.remindAt });
    }
    emit("week");
  }

  async function undo() {
    if (!last) return;
    const { item, choice } = last;
    setLast(null);
    setHandled((h) => { const n = { ...h }; delete n[item.id]; return n; });
    if (choice === "done" || choice === "drop") await reopenItem(item.id);
    else if (choice === "someday") await moveToSomeday(item.id, false);
    else await editItem(item.id, { dueDate: item.due_date, remindAt: item.remind_at, someday: item.someday });
    emit("week");
  }

  return { handled, last, decide, undo, isOpen: (i: Item) => !handled[i.id] };
}

export function UndoBar({ last, onUndo }: { last: { item: Item; choice: CloseChoice } | null; onUndo: () => void }) {
  if (!last) return null;
  return (
    <Card>
      <Row style={{ justifyContent: "space-between" }}>
        <Body style={{ flex: 1 }} numberOfLines={1}>{SAID[last.choice]}: {last.item.title}</Body>
        <Button small kind="ghost" icon="arrow-counter-clockwise" title="Undo" onPress={onUndo} />
      </Row>
    </Card>
  );
}

/** An item row with its taps underneath. */
export function CloseRow({ item, choices, onDecide, right }: { item: Item; choices: CloseChoice[]; onDecide: (i: Item, c: CloseChoice) => void; right?: React.ReactNode }) {
  return (
    <View style={{ gap: 4 }}>
      <ItemRow item={item} right={right} />
      <View style={{ paddingBottom: 10 }}>
        <TapRow taps={choices.map((c) => ({ icon: CHOICE_ICON[c], label: BUTTON[c], a11y: `${BUTTON[c]}: ${item.title}`, onPress: () => onDecide(item, c) }))} />
      </View>
    </View>
  );
}
