import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { CardPicture, friendlyError, pickPicture, Stamp } from "../../components/BoardBits";
import { Body, Button, Card, Chip, Field, H1, H3, Label, Mono, Muted, ProgressBar, Row, Screen, Sheet } from "../../components/ui";
import { boardApi, planLine, PillarFullError, type BoardCard } from "../../lib/board";
import { useCached } from "../../lib/hooks";
import { journal } from "../../lib/journal";
import { ymd } from "../../lib/logic";
import { PILLAR_LABEL, useTheme } from "../../lib/theme";

const dayLabel = (d: string | null) => {
  if (!d) return "";
  const [y, m, dd] = d.slice(0, 10).split("-").map(Number);
  return new Date(y!, m! - 1, dd!).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};
const plusMonths = (from: string, n: number) => {
  const [y, m, d] = from.split("-").map(Number);
  return ymd(new Date(y!, m! - 1 + n, d!));
};

export default function CardDetail() {
  const t = useTheme();
  const { id, ask } = useLocalSearchParams<{ id: string; ask?: string }>();
  const { data: card, setData, error } = useCached<BoardCard>(`board.card.${id}`, () => boardApi.card(String(id)), ["board"]);
  const [menu, setMenu] = useState(false);
  const [cameTrue, setCameTrue] = useState(false);
  const [overdue, setOverdue] = useState(false);
  const [undoFor, setUndoFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const opened = useRef(false);

  // Opened from the board's "is done" / "date passed" line, or straight after Done in Goals.
  useEffect(() => {
    if (!card || opened.current) return;
    opened.current = true;
    if (ask === "came_true" && card.state === "board") setCameTrue(true);
    if (ask === "overdue" && card.overdue) setOverdue(true);
  }, [card, ask]);

  // The 10 s undo after Came true.
  useEffect(() => {
    if (!undoFor) return;
    const timer = setTimeout(() => setUndoFor(null), 10_000);
    return () => clearTimeout(timer);
  }, [undoFor]);

  const header = (
    <Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
      <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
      {card ? <Pressable onPress={() => setMenu(true)} hitSlop={12} accessibilityLabel="Card menu"><Feather name="more-vertical" size={22} color={t.ink} /></Pressable> : null}
    </Row>
  );

  if (!card) {
    return <Screen header={header}><Muted>{error ?? "Loading…"}</Muted></Screen>;
  }

  async function run<T>(fn: () => Promise<T>, after?: (r: T) => void) {
    setBusy(true);
    try {
      const r = await fn();
      if (r && typeof r === "object" && "id" in (r as object)) setData(r as unknown as BoardCard);
      after?.(r);
    } catch (e) {
      if (e instanceof PillarFullError) {
        Alert.alert(e.message, "Swap a card out on the board first, or keep this one on the Later shelf.");
      } else Alert.alert("That didn't work", friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  const g = card.goal;
  const line = planLine(card.woop);
  const today = ymd(new Date());
  const progress = g?.target ? Math.min(1, (g.current ?? 0) / g.target) : null;

  return (
    <Screen header={header}>
      <CardPicture card={card} style={{ height: 300 }}>{card.state === "came_true" ? <Stamp kind={card.came_true_kind} /> : null}</CardPicture>
      <Label>{PILLAR_LABEL[card.pillar]}{g?.due_date ? ` · by ${dayLabel(g.due_date)}` : g ? "" : " · Dream, no goal yet"}</Label>
      <H1>{card.title}</H1>
      {card.was_goal ? <Muted>Was a goal. Its card stays here as a dream.</Muted> : null}
      {progress != null && g ? (
        <View style={{ gap: 4 }}>
          <Row style={{ justifyContent: "space-between" }}><Muted>{g.measure ?? "Progress"}</Muted><Mono>{g.current ?? 0} / {g.target}{g.unit ? ` ${g.unit}` : ""}</Mono></Row>
          <ProgressBar value={progress} color={t.pillar[card.pillar]} />
        </View>
      ) : null}

      {card.goalDone ? (
        <Card edge={t.action}>
          <Body>The goal is done. Move this to Came true?</Body>
          <Button title="It came true" onPress={() => setCameTrue(true)} />
        </Card>
      ) : null}
      {card.overdue ? (
        <Card edge={t.critical} onPress={() => setOverdue(true)}>
          <Body>The date passed. What now?</Body>
          <Muted>Push the date, change the plan, or let it go.</Muted>
        </Card>
      ) : null}

      {line ? (
        <Card>
          {card.woop.obstacle ? <><Label>In the way</Label><Body>{card.woop.obstacle}</Body></> : null}
          <Label>If that happens, then I'll</Label>
          <Body>{card.woop.plan}</Body>
        </Card>
      ) : card.state === "board" || card.state === "later" ? (
        <Card>
          <H3>No plan yet</H3>
          <Muted>Two taps and Magnus can bring this up at the right moment.</Muted>
          <Button small title="Add a plan" onPress={() => router.push({ pathname: "/board/add", params: { cardId: card.id } })} />
        </Card>
      ) : null}

      {card.last_step ? <Muted>Last step {dayLabel(card.last_step_on)}: {card.last_step}</Muted> : null}
      {card.state === "came_true" ? <Muted>Pinned {dayLabel(card.created_at)} · came true {dayLabel(card.came_true_at)}</Muted> : null}

      {card.state === "board" || card.state === "later" ? (
        <Row gap={8}>
          {line ? <Button title="Change plan" kind="secondary" style={{ flex: 1 }} onPress={() => router.push({ pathname: "/board/add", params: { cardId: card.id } })} /> : null}
          <Button title="It came true" style={{ flex: 1 }} onPress={() => setCameTrue(true)} />
        </Row>
      ) : null}

      {undoFor ? (
        <Card style={{ backgroundColor: t.sunk }}>
          <Row>
            <Body style={{ flex: 1 }}>{card.title} came true</Body>
            <Button small kind="secondary" title="Undo" onPress={() => { setUndoFor(null); void run(() => boardApi.undoCameTrue(card.id)); }} />
          </Row>
        </Card>
      ) : null}

      <CameTrueSheet
        visible={cameTrue} card={card} busy={busy} onClose={() => setCameTrue(false)}
        onConfirm={(kind, journalLine) => void run(() => boardApi.cameTrue(card.id, kind), () => {
          setCameTrue(false);
          setUndoFor(card.id);
          if (journalLine?.trim()) void journal({ kind: "text", text: journalLine.trim() });
        })}
      />

      <Sheet visible={overdue} onClose={() => setOverdue(false)} title={card.title}>
        <Muted>The date passed{g?.due_date ? ` (${dayLabel(g.due_date)})` : ""}. What now?</Muted>
        <Label>Push the date</Label>
        <Row gap={8}>
          {[1, 3].map((n) => (
            <Chip key={n} label={`+${n} month${n > 1 ? "s" : ""}`} onPress={() => void run(() => boardApi.overdue(card.id, { action: "push", dueDate: plusMonths(g?.due_date && g.due_date > today ? g.due_date : today, n) }), () => setOverdue(false))} />
          ))}
        </Row>
        <Button title="Change the plan" kind="secondary" onPress={() => void run(() => boardApi.overdue(card.id, { action: "change_plan" }), () => { setOverdue(false); router.push({ pathname: "/board/add", params: { cardId: card.id } }); })} />
        <Button title="Let it go" kind="ghost" onPress={() => Alert.alert("Let it go?", "Letting go isn't failing. The goal is dropped with a note, and the card moves to Let go, which frees a spot.", [
          { text: "Cancel" },
          { text: "Let it go", onPress: () => void run(() => boardApi.overdue(card.id, { action: "let_go" }), () => setOverdue(false)) },
        ])} />
        <Button title="Not now" kind="ghost" onPress={() => void run(() => boardApi.overdue(card.id, { action: "not_now" }), () => setOverdue(false))} />
        <Muted>We ask once, not every day.</Muted>
      </Sheet>

      <Sheet visible={menu} onClose={() => setMenu(false)} title={card.title}>
        <Button title="Change picture" kind="secondary" onPress={() => { setMenu(false); void pickPicture().then((uri) => { if (uri) void run(() => boardApi.changePicture(card.id, uri)); }); }} />
        {card.state === "board" ? <Button title="Move to Later" kind="secondary" onPress={() => { setMenu(false); void run(() => boardApi.update(card.id, { state: "later" })); }} /> : null}
        {card.state === "later" ? <Button title="Put back on the board" kind="secondary" onPress={() => { setMenu(false); void run(() => boardApi.update(card.id, { state: "board" })); }} /> : null}
        {card.state === "came_true" ? <Button title="Undo came true" kind="secondary" onPress={() => { setMenu(false); void run(() => boardApi.undoCameTrue(card.id)); }} /> : null}
        <Button title="Delete card" kind="danger" onPress={() => Alert.alert("Delete this card?", "The photo is removed from storage too. Your goal and its journal lines stay.", [
          { text: "Cancel" },
          { text: "Delete", style: "destructive", onPress: () => { setMenu(false); void run(() => boardApi.remove(card.id), () => router.back()); } },
        ])} />
      </Sheet>
      {busy ? <Muted>Saving…</Muted> : null}
    </Screen>
  );
}

function CameTrueSheet({ visible, card, busy, onClose, onConfirm }: {
  visible: boolean; card: BoardCard; busy: boolean; onClose: () => void;
  onConfirm: (kind: "came_true" | "close_enough", journalLine: string | null) => void;
}) {
  const [kind, setKind] = useState<"came_true" | "close_enough">("came_true");
  const [line, setLine] = useState("");
  // A draft only: nothing goes to the journal without a tap, and it never adds names you didn't say.
  useEffect(() => { if (visible) setLine(`${card.title}: ${kind === "close_enough" ? "close enough, and I'll take it." : "it came true."}`); }, [visible, kind, card.title]);
  return (
    <Sheet visible={visible} onClose={onClose} title="Came true">
      <Row gap={8}>
        <Chip label="Came true" selected={kind === "came_true"} onPress={() => setKind("came_true")} />
        <Chip label="Close enough" selected={kind === "close_enough"} onPress={() => setKind("close_enough")} />
      </Row>
      <Field label="One line for your journal" value={line} onChangeText={setLine} multiline maxLength={500} hint="Edit it or clear it. It's saved only when you tap below." />
      <Button title={line.trim() ? "Save to Journal" : "Move to Came true"} busy={busy} onPress={() => onConfirm(kind, line.trim() || null)} />
      {line.trim() ? <Button title="Skip the journal line" kind="ghost" disabled={busy} onPress={() => onConfirm(kind, null)} /> : null}
      <Muted>The card moves to Came true and frees a {PILLAR_LABEL[card.pillar]} spot.</Muted>
    </Sheet>
  );
}
