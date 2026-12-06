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
import { CATEGORY_META, rupees, shortDate, spendsApi } from "../lib/spends";
import { Muted, PillarDot, Row } from "./ui";

const TYPE_LABEL: Record<string, string> = {
  todo: "Todo", reminder: "Reminder", event: "Event", moment: "Moment", shopping: "Shopping", list_item: "List",
  idea: "Idea", follow_up: "Follow-up", decision: "Decision", waiting_on: "Waiting on",
};
const ACTION_LABEL: Record<string, string> = {
  start: "Started", done: "Done", pause: "Paused", resume: "Resumed", drop: "Let go", reopen: "Reopened", progress: "Progress logged",
};

const SPEND_HEADLINE: Record<Extract<Card, { kind: "spend" }>["outcome"], string> = {
  added: "Spend noted", merged: "Matched with your bank email", possible_duplicate: "Noted, maybe already counted", edited: "Spend updated", deleted: "Spend removed",
};

function headline(c: Card): string {
  switch (c.kind) {
    case "saved": return c.item.list ? `Added to ${LIST_META[c.item.list].label}` : `Saved as ${TYPE_LABEL[c.item.type]?.toLowerCase() ?? c.item.type}`;
    case "duplicate": return "Already there, saved again";
    case "updated": return ACTION_LABEL[c.action] ?? "Updated";
    case "mode": return `${c.mode.label} until ${c.mode.ends_on}`;
    case "moment_fallback": return "Kept as a moment";
    case "spend": return SPEND_HEADLINE[c.outcome];
  }
}

/** A card for each change Magnus made. Edit opens the item; Undo reverses the whole capture. */
export function ActionCard({ card, onUndo, undone }: { card: Card; onUndo?: () => Promise<void>; undone?: boolean }) {
  const t = useTheme();
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState(false);
  const item = "item" in card ? card.item : null;
  const edge = item?.pillar ? t.pillar[item.pillar] : card.kind === "spend" ? t.pillar.wealth : card.kind === "mode" ? t.muted : t.line;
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

  async function spendAnswer(fn: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); setAnswered(true); } catch (e) { Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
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
      {card.kind === "spend" ? <SpendBody card={card} undone={!!undone} /> : null}
      {card.kind === "mode" ? <Muted>{card.pausedCount ? `${card.pausedCount} item${card.pausedCount > 1 ? "s" : ""} paused till then.` : "Nothing needed pausing."}</Muted> : null}
      {card.kind === "duplicate" ? <Muted>You already have “{card.existing.title}”.</Muted> : null}
      {item && (when || item.person || item.place) ? (
        <Muted>{[when, item.person, item.place ? `@ ${item.place}` : null].filter(Boolean).join(" · ")}</Muted>
      ) : null}
      {item?.original_text && item.original_text !== item.title ? <Muted numberOfLines={2} style={{ fontStyle: "italic" }}>“{item.original_text}”</Muted> : null}
      {!undone ? (
        <Row gap={16} style={{ marginTop: 2, flexWrap: "wrap" }}>
          {item ? <Link label="Edit" onPress={() => router.push(`/item/${item.id}`)} /> : null}
          {card.kind === "spend" && card.outcome !== "deleted" ? <Link label="Edit" onPress={() => router.push(`/spend/${card.spend.id}`)} /> : null}
          {card.kind === "spend" && card.outcome === "possible_duplicate" && card.duplicateOf && !answered ? (
            <>
              <Link label="Same, count once" disabled={busy} onPress={() => void spendAnswer(() => spendsApi.merge(card.spend.id, card.duplicateOf!.id))} />
              <Link label="Different" disabled={busy} onPress={() => void spendAnswer(() => spendsApi.separate(card.spend.id))} />
            </>
          ) : null}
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

/** A spend Magnus noted from chat: amount, place, why, and what happened with the bank email. */
function SpendBody({ card, undone }: { card: Extract<Card, { kind: "spend" }>; undone: boolean }) {
  const t = useTheme();
  const s = card.spend;
  const bits = [CATEGORY_META[s.category]?.label, shortDate(s.spent_at), s.my_share != null ? `your share ${rupees(s.my_share)}` : null].filter(Boolean);
  return (
    <>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 16, color: t.ink, textDecorationLine: undone || card.outcome === "deleted" ? "line-through" : "none" }}>
        {rupees(s.amount)}{s.merchant ? ` · ${s.merchant}` : ""}
      </Text>
      {s.reason ? <Muted>“{s.reason}”</Muted> : null}
      <Muted>{bits.join(" · ")}</Muted>
      {card.outcome === "merged" ? (
        <Muted>
          {card.sender ? `${card.sender} already had it` : "Your bank email already had it"}
          {card.saidAmount != null && card.bankAmount != null && card.saidAmount !== card.bankAmount ? `: ${rupees(card.bankAmount)}, not ${rupees(card.saidAmount)}. Using the bank's amount.` : ". Counted once."}
        </Muted>
      ) : null}
      {card.outcome === "possible_duplicate" && card.duplicateOf ? (
        <Muted>Same as {rupees(card.duplicateOf.amount)}{card.duplicateOf.merchant ? ` at ${card.duplicateOf.merchant}` : ""} on {shortDate(card.duplicateOf.spent_at)}?</Muted>
      ) : null}
    </>
  );
}
