import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { api } from "../lib/api";
import { addToCalendar, askGoogle, cachedGoogle, removeFromCalendar } from "../lib/google";
import { emit } from "../lib/bus";
import { removeCachedItem } from "../lib/db";
import { cancelReminder } from "../lib/notify";
import { whenLabel } from "../lib/logic";
import { font, useTheme } from "../lib/theme";
import type { Card } from "../lib/types";
import { LIST_META } from "../lib/types";
import { Muted, PillarDot, Row } from "./ui";

const TYPE_LABEL: Record<string, string> = {
  todo: "Todo", reminder: "Reminder", event: "Event", moment: "Moment", shopping: "Shopping", list_item: "List",
  idea: "Idea", follow_up: "Follow-up", decision: "Decision", waiting_on: "Waiting on",
};
const ACTION_LABEL: Record<string, string> = {
  start: "Started", done: "Done", pause: "Paused", resume: "Resumed", drop: "Let go", reopen: "Reopened", progress: "Progress logged",
};

function headline(c: Card): string {
  switch (c.kind) {
    case "saved": return c.item.list ? `Added to ${LIST_META[c.item.list].label}` : `Saved as ${TYPE_LABEL[c.item.type]?.toLowerCase() ?? c.item.type}`;
    case "duplicate": return "Already there, saved again";
    case "updated": return ACTION_LABEL[c.action] ?? "Updated";
    case "mode": return `${c.mode.label} until ${c.mode.ends_on}`;
    case "moment_fallback": return "Kept as a moment";
  }
}

/** A card for each change Magnus made. Edit opens the item; Undo reverses the whole capture. */
export function ActionCard({ card, onUndo, undone }: { card: Card; onUndo?: () => Promise<void>; undone?: boolean }) {
  const t = useTheme();
  const [busy, setBusy] = useState(false);
  const item = "item" in card ? card.item : null;
  const edge = item?.pillar ? t.pillar[item.pillar] : card.kind === "mode" ? t.muted : t.line;
  const when = item ? whenLabel(item, new Date()) : null;
  const [calItem, setCalItem] = useState(item);
  const google = cachedGoogle();
  const canCalendar = !!item && !undone && !!google?.configured && !!(item.event_start || item.remind_at || item.due_date)
    && (item.type === "event" || item.type === "reminder");
  const onCalendar = !!calItem?.google_event_id;

  async function toggleCalendar() {
    if (!item) return;
    if (!onCalendar && !(await askGoogle("calendar"))) return;
    setBusy(true);
    try { setCalItem(onCalendar ? await removeFromCalendar(item.id) : await addToCalendar(item.id)); }
    catch (e) { Alert.alert("Google Calendar", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function undoOne() {
    if (!onUndo) return;
    setBusy(true);
    try { await onUndo(); } catch (e) { Alert.alert("Couldn't undo", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function keepOriginal() {
    if (card.kind !== "duplicate") return;
    setBusy(true);
    try {
      await api.deleteItem(card.item.id);
      removeCachedItem(card.item.id);
      void cancelReminder(card.item.id);
      emit("items", "today");
    } finally { setBusy(false); }
  }

  return (
    <View style={{ backgroundColor: t.surface, borderRadius: 16, borderWidth: 1, borderColor: t.line, borderLeftWidth: 3, borderLeftColor: edge, padding: 12, gap: 6, opacity: undone ? 0.5 : 1 }}>
      <Row>
        <PillarDot pillar={item?.pillar} />
        <Muted style={{ flex: 1 }}>{undone ? "Undone" : headline(card)}</Muted>
      </Row>
      {item ? (
        <Text style={{ fontFamily: font.bodySemi, fontSize: 16, color: t.ink, textDecorationLine: undone ? "line-through" : "none" }}>{item.title}</Text>
      ) : null}
      {card.kind === "mode" ? <Muted>{card.pausedCount ? `${card.pausedCount} item${card.pausedCount > 1 ? "s" : ""} paused till then.` : "Nothing needed pausing."}</Muted> : null}
      {card.kind === "duplicate" ? <Muted>You already have “{card.existing.title}”.</Muted> : null}
      {item && (when || item.person || item.place) ? (
        <Muted>{[when, item.person, item.place ? `@ ${item.place}` : null].filter(Boolean).join(" · ")}</Muted>
      ) : null}
      {item?.original_text && item.original_text !== item.title ? <Muted numberOfLines={2} style={{ fontStyle: "italic" }}>“{item.original_text}”</Muted> : null}
      {!undone ? (
        <Row gap={16} style={{ marginTop: 2, flexWrap: "wrap" }}>
          {item ? <Link label="Edit" onPress={() => router.push(`/item/${item.id}`)} /> : null}
          {item?.type === "moment" ? <Link label="See moments" onPress={() => router.push("/moments")} /> : null}
          {card.kind === "duplicate" ? <Link label="Keep only the old one" onPress={() => void keepOriginal()} disabled={busy} /> : null}
          {onUndo ? <Link label={busy ? "Undoing…" : "Undo"} onPress={() => void undoOne()} disabled={busy} /> : null}
          {canCalendar ? <Link label={onCalendar ? "On Google Calendar · Remove" : "Add to Google Calendar"} onPress={() => void toggleCalendar()} disabled={busy} /> : null}
        </Row>
      ) : null}
    </View>
  );
}

function Link({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={8} accessibilityRole="button">
      <Text style={{ fontFamily: font.bodySemi, fontSize: 14, color: t.ink, opacity: disabled ? 0.5 : 1 }}>{label}</Text>
    </Pressable>
  );
}
