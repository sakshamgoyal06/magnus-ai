import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { api } from "../lib/api";
import { addToCalendar, askGoogle, cachedGoogle, removeFromCalendar } from "../lib/google";
import { emit } from "../lib/bus";
import { removeCachedItem } from "../lib/db";
import { cancelReminder } from "../lib/notify";
import { CHECK_LABEL, receiptLine, whenLabel, ymd } from "../lib/logic";
import { MODE_ICON } from "../lib/icons/pick";
import { modeTitle } from "../lib/modeText";
import { font, radius, useTheme } from "../lib/theme";
import type { Card, Item } from "../lib/types";
import { ROLE_LABEL, TYPE_LABEL as KIND_LABEL } from "../lib/types";
import { listLabel } from "../lib/lists";
import { describe } from "../lib/rhythm";
import { MoveSheet } from "./MoveSheet";
import { CATEGORY_META, rupees, shortDate, spendsApi } from "../lib/spends";
import { CountedCard } from "./Counted";
import { Icon, Tile, type IconName } from "./Icon";
import { itemIcon } from "./ItemRow";
import { PhotoStrip } from "./ItemPhotos";
import { LearnCardBody } from "./LearnCard";
import { openPlan } from "./DayPlan";
import { Mono, Muted, Pill, Row } from "./ui";
import { PlaceCardBody, placeHeadline } from "./PlaceCards";

const TYPE_LABEL: Record<string, string> = KIND_LABEL;
const ACTION_LABEL: Record<string, string> = {
  start: "Started", done: "Done", pause: "Paused", resume: "Resumed", drop: "Let go", reopen: "Reopened", progress: "Progress logged",
};

const SPEND_HEADLINE: Record<Extract<Card, { kind: "spend" }>["outcome"], string> = {
  added: "Spend noted", merged: "Matched with your bank email", possible_duplicate: "Noted, maybe already counted", edited: "Spend updated", deleted: "Spend removed",
};

export function headline(c: Card): string {
  switch (c.kind) {
    case "saved":
      if (c.item.needs_sort) return "Not sure where this goes";
      if (c.newList) return `New list: ${c.newList.name}`;
      return c.item.list ? `Added to ${listLabel(c.item.list)}` : `Saved as ${TYPE_LABEL[c.item.type]?.toLowerCase() ?? c.item.type}`;
    case "duplicate": return c.people ? `Already on ${c.item.list ? listLabel(c.item.list) : "your list"}` : "Already there, saved again";
    case "moved": return `Moved to ${c.item.list ? listLabel(c.item.list) : TYPE_LABEL[c.item.type]?.toLowerCase() ?? c.item.type}`;
    case "people": return c.changes.map((x) => `${x.added ? "" : "No longer: "}${x.name} ${ROLE_LABEL[x.role]}`).join(" · ");
    case "person": return c.created ? "New person" : "Updated person";
    case "updated": return ACTION_LABEL[c.action] ?? "Updated";
    case "mode": return c.ended ? `${c.mode.label} ended` : modeTitle(c.mode, ymd(new Date()));
    case "moment_fallback": return "Kept as a moment";
    case "journal": return "Kept in your journal";
    case "routine": return { created: c.routine.kind === "block" ? "Blocked in your week" : "In your week", updated: "Routine changed", stopped: "Routine stopped" }[c.action];
    case "spend": return SPEND_HEADLINE[c.outcome];
    case "goal": return c.finished ? "Finished, and counted" : c.ticked ? "Logged, and today's step is done" : "Logged for your goal";
    case "plan": return `Your plan for ${c.label}`;
    case "learn": return "Tell me a bit more";
    case "place": case "place_pin": case "place_choices": return placeHeadline(c);
  }
}

/** A card for each change Magnus made. Edit opens the item; Undo reverses the whole capture. */
export function ActionCard({ card, onUndo, undone, captureId, onCard }: {
  card: Card; onUndo?: () => Promise<void>; undone?: boolean; captureId?: string | null;
  /** The card changed after it was sent (a yes or no): keep it that way on the phone. */
  onCard?: (c: Card) => void;
}) {
  const t = useTheme();
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [moving, setMoving] = useState(false);
  const [placed, setPlaced] = useState<Item | null>(null);
  const item = placed ?? ("item" in card && card.item ? card.item : null);
  // A guess: filed where Magnus thought best, with the other places one tap away.
  const guess = !!item && card.kind === "saved" && !placed && !item.needs_sort && item.confidence != null && item.confidence < 0.8;
  const when = item ? whenLabel(item, new Date()) : null;
  // Receipt: where it went (headline) and when it comes back, saying if Magnus picked the date.
  const whenGuessed = card.kind === "saved" && !!card.whenGuessed && !placed;
  const receipt = item ? receiptLine(item, new Date(), { whenGuessed }) : null;
  const checks = card.kind === "saved" && !placed ? (card.check ?? []).filter((c) => c !== "date") : [];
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
    <View style={{ backgroundColor: t.surface, borderRadius: radius, borderWidth: t.dark ? 0 : 1, borderColor: t.line, padding: 14, gap: 8, opacity: undone ? 0.5 : 1 }}>
      <Row gap={12} style={{ alignItems: "flex-start" }}>
        <Tile name={cardIcon(card, item)} pillar={item?.pillar ?? (card.kind === "spend" ? "wealth" : card.kind === "routine" ? card.routine.pillar : card.kind === "goal" ? card.pillar : null)} kind="solid" size={42} />
        <View style={{ flex: 1 }}>
          <Row gap={6}>
            <Muted style={{ flexShrink: 1 }}>{undone ? "Undone" : placed ? `Moved to ${placed.list ? listLabel(placed.list) : TYPE_LABEL[placed.type]?.toLowerCase()}` : headline(card)}</Muted>
            {(guess || checks.length) && !undone ? <Pill icon="question" text="Check" /> : null}
          </Row>
          {item ? <Text style={{ fontFamily: font.bodySemi, fontSize: 17, lineHeight: 23, color: t.ink, textDecorationLine: undone ? "line-through" : "none" }}>{item.title}</Text> : null}
          {receipt ? <Muted>{receipt}</Muted> : null}
          {card.kind === "spend" ? <SpendBody card={card} undone={!!undone} /> : null}
          {card.kind === "routine" ? (
            <>
              <Text style={{ fontFamily: font.bodySemi, fontSize: 17, lineHeight: 23, color: t.ink, textDecorationLine: undone || card.action === "stopped" ? "line-through" : "none" }}>{card.routine.title}</Text>
              <Muted>{describe(card.routine)}</Muted>
            </>
          ) : null}
          {card.kind === "goal" ? (
            <>
              <Text style={{ fontFamily: font.bodySemi, fontSize: 17, lineHeight: 23, color: t.ink, textDecorationLine: undone ? "line-through" : "none" }}>{card.finished && card.piece ? card.piece.title : card.note ?? card.line ?? card.title}</Text>
              <Muted>{[card.title, card.line && card.note ? card.line : null].filter(Boolean).join(" · ")}</Muted>
              {!undone && card.reached.length ? <Muted>Milestone reached: {card.reached.join(", ")}</Muted> : !undone && card.milestone ? <Muted>Next stop: {card.milestone}</Muted> : null}
            </>
          ) : null}
          {card.kind === "plan" ? (
            <>
              <Text style={{ fontFamily: font.bodySemi, fontSize: 17, lineHeight: 23, color: t.ink }}>{card.headline}</Text>
              {card.rows.map((r) => <Row key={`${r.from}${r.title}`} gap={10}><Mono style={{ width: 46 }}>{r.from}</Mono><Muted color={t.ink} numberOfLines={1} style={{ flex: 1 }}>{r.title}</Muted></Row>)}
              {card.more ? <Muted>and {card.more} more</Muted> : null}
            </>
          ) : null}
          {card.kind === "learn" ? <Muted>Only if you like. It helps me plan.</Muted> : null}
          {card.kind === "person" ? (
            <>
              <Text style={{ fontFamily: font.bodySemi, fontSize: 17, lineHeight: 23, color: t.ink }}>{card.person.name}</Text>
              <Muted>{[card.person.relation, card.person.aliases.length ? `also ${card.person.aliases.join(", ")}` : null, card.person.tastes].filter(Boolean).join(" · ")}</Muted>
            </>
          ) : null}
        </View>
      </Row>
      {card.kind === "learn" && !undone ? <LearnCardBody card={card} captureId={captureId ?? null} onCard={onCard} /> : null}
      {card.kind === "journal" ? <Muted numberOfLines={3} style={{ textDecorationLine: undone ? "line-through" : "none" }}>“{card.text}”</Muted> : null}
      {card.kind === "journal" && card.entryId && card.counted?.length && !undone ? <CountedCard entryId={card.entryId} counted={card.counted} /> : null}
      {card.kind === "place" || card.kind === "place_pin" || card.kind === "place_choices" ? <PlaceCardBody card={card} undone={!!undone} /> : null}
      {card.kind === "mode" ? <Muted>{card.ended ? (card.pausedCount ? `${card.pausedCount} thing${card.pausedCount > 1 ? "s are" : " is"} back.` : "Back to normal.")
        : card.pausedCount ? `${card.pausedCount} thing${card.pausedCount > 1 ? "s pause" : " pauses"} and ${card.pausedCount > 1 ? "come" : "comes"} back when it ends.` : "Nothing needs pausing."}</Muted> : null}
      {card.kind === "duplicate" && !card.people ? <Muted>You already have “{card.existing.title}”.</Muted> : null}
      {card.kind === "duplicate" && card.people?.length ? <Muted>{card.people.map((p) => `${p.name} ${ROLE_LABEL[p.role]} it`).join(" · ")}</Muted> : null}
      {card.kind === "saved" && card.people?.length ? <Muted>{card.people.map((p) => `${ROLE_LABEL[p.role]} ${p.name}`).join(" · ")}</Muted> : null}
      {checks.length && !undone ? <Muted>Worth a look: {checks.map((c) => CHECK_LABEL[c] ?? c).join(", ")}</Muted> : null}
      {item?.original_text && item.original_text !== item.title ? <Muted numberOfLines={2}>“{item.original_text}”</Muted> : null}
      {item?.photos?.length && !undone ? <PhotoStrip item={item} size={64} /> : null}
      {!undone ? (
        <Row gap={6} style={{ marginTop: 4, flexWrap: "wrap" }}>
          {item ? <Link icon="pencil-simple" label="Edit" onPress={() => router.push(`/item/${item.id}`)} /> : null}
          {item && (card.kind === "saved" || card.kind === "moved") ? <Link icon="folder" label="Move" onPress={() => setMoving(true)} /> : null}
          {item && card.kind === "saved" && when && item.type !== "event" ? <Link icon="bell" label="Time" onPress={() => router.push(`/item/${item.id}`)} /> : null}
          {card.kind === "person" ? <Link label="Open" onPress={() => router.push(`/person/${card.person.id}`)} /> : null}
          {card.kind === "spend" && card.outcome !== "deleted" ? <Link icon="pencil-simple" label="Edit" onPress={() => router.push(`/spend/${card.spend.id}`)} /> : null}
          {card.kind === "spend" && card.outcome === "possible_duplicate" && card.duplicateOf && !answered ? (
            <>
              <Link label="Same, count once" disabled={busy} onPress={() => void spendAnswer(() => spendsApi.merge(card.spend.id, card.duplicateOf!.id))} />
              <Link label="Different" disabled={busy} onPress={() => void spendAnswer(() => spendsApi.separate(card.spend.id))} />
            </>
          ) : null}
          {card.kind === "plan" && card.day >= ymd(new Date()) ? <Link icon="calendar-dots" label={card.locked ? "Open the plan" : "Open and lock it in"} onPress={() => openPlan(card.day)} /> : null}
          {card.kind === "routine" ? <Link icon="pencil-simple" label="Edit" onPress={() => router.push("/routines")} /> : null}
          {card.kind === "goal" ? <Link icon="pencil-simple" label="Edit" onPress={() => (card.piece && card.finished ? router.push(`/item/${card.piece.id}`) : router.push({ pathname: "/path/[id]", params: { id: card.goalId } }))} /> : null}
          {card.kind === "mode" ? <Link icon="pencil-simple" label="Edit" onPress={() => router.push("/modes")} /> : null}
          {card.kind === "journal" ? <Link label="Open journal" onPress={() => router.push("/journal")} /> : null}
          {item?.type === "moment" ? <Link label="See moments" onPress={() => router.push("/moments")} /> : null}
          {card.kind === "duplicate" && !card.people ? <Link label="Keep only the old one" onPress={() => void keepOriginal()} disabled={busy} /> : null}
          {onUndo && card.kind !== "plan" ? <Link icon="arrow-counter-clockwise" label={busy ? "Undoing…" : "Undo"} onPress={() => void undoOne()} disabled={busy} /> : null}
          {canCalendar ? <Link icon="calendar-dots" label={onCalendar ? "Take off Google Calendar" : "Add to Google Calendar"} onPress={() => void toggleCalendar()} disabled={busy} /> : null}
        </Row>
      ) : null}
      {item && moving ? <MoveSheet item={item} open={moving} onClose={() => setMoving(false)} onMoved={setPlaced} /> : null}
    </View>
  );
}

function cardIcon(c: Card, item: Item | null): IconName {
  if (item) return itemIcon(item);
  if (c.kind === "spend") return CATEGORY_META[c.spend.category]?.icon ?? "tag";
  if (c.kind === "goal") return "target";
  if (c.kind === "plan") return "calendar-dots";
  if (c.kind === "learn") return "chat-circle";
  if (c.kind === "mode") return MODE_ICON[c.mode.kind] ?? "cloud-rain";
  if (c.kind === "journal") return "notebook";
  if (c.kind === "routine") return c.routine.kind === "block" ? "briefcase" : "repeat";
  if (c.kind === "place" || c.kind === "place_pin" || c.kind === "place_choices") return "map-pin";
  return "user";
}

function Link({ label, onPress, disabled, icon }: { label: string; onPress: () => void; disabled?: boolean; icon?: IconName }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={4} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 11, borderRadius: 11, backgroundColor: t.raised, opacity: disabled ? 0.5 : pressed ? 0.7 : 1 })}>
      {icon ? <Icon name={icon} size={15} color={t.ink} /> : null}
      <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.ink }}>{label}</Text>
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
      <Text style={{ fontFamily: font.bodySemi, fontSize: 17, lineHeight: 23, color: t.ink, textDecorationLine: undone || card.outcome === "deleted" ? "line-through" : "none" }}>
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
