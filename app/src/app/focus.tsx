import Feather from "@expo/vector-icons/Feather";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Button, Chip, H2, Label, Muted, PillarDot, Row } from "../components/ui";
import { emit } from "../lib/bus";
import { cachedItem, cachedItems, getKv, setKv } from "../lib/db";
import { useNow } from "../lib/hooks";
import { mmss, nextRound, POMODORO, type RoundKind } from "../lib/logic";
import { cancelFocusBell, scheduleFocusBell } from "../lib/notify";
import { call, newId } from "../lib/sync";
import { font, useTheme, type Pillar } from "../lib/theme";

interface Round { clientId: string; kind: RoundKind; minutes: number; startedAt: string; itemId: string | null; title: string | null; pillar: Pillar | null; focusDone: number }
const KEY = "pomodoro";

async function logRound(r: Round, completed: boolean) {
  const actual = Math.min(r.minutes, (Date.now() - new Date(r.startedAt).getTime()) / 60_000);
  await call({ method: "POST", path: "/v1/sessions", json: {
    clientId: r.clientId, itemId: r.itemId, pillar: r.pillar, kind: r.kind, startedAt: r.startedAt,
    plannedMinutes: r.minutes, actualMinutes: Math.round(actual * 10) / 10, completed,
  } });
  emit("week");
}

/** Pomodoro: 25 focus / 5 break, a long 15 after every 4th round. Survives closing the app; the bell is a notification. */
export default function Focus() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { itemId } = useLocalSearchParams<{ itemId?: string }>();
  const now = useNow(1000);
  const [round, setRound] = useState<Round | null>(() => getKv<Round>(KEY));
  const [pickedId, setPickedId] = useState<string | null>(itemId ?? round?.itemId ?? null);
  const picked = pickedId ? cachedItem(pickedId) : null;
  const candidates = cachedItems().filter((i) => (i.status === "doing" || i.status === "active") && !i.someday && ["todo", "idea", "follow_up", "list_item"].includes(i.type)).slice(0, 8);

  const endsAt = round ? new Date(round.startedAt).getTime() + round.minutes * 60_000 : 0;
  const left = round ? Math.max(0, (endsAt - now.getTime()) / 1000) : POMODORO.focus * 60;
  const finished = !!round && left <= 0;

  useEffect(() => {
    if (!finished || !round) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    void logRound(round, true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  function begin(kind: RoundKind, minutes: number, focusDone: number) {
    const r: Round = { clientId: newId(), kind, minutes, startedAt: new Date().toISOString(), itemId: picked?.id ?? null, title: picked?.title ?? null, pillar: picked?.pillar ?? null, focusDone };
    setKv(KEY, r); setRound(r);
    void scheduleFocusBell(new Date(Date.now() + minutes * 60_000), kind, r.title);
  }
  async function stop() {
    if (round && !finished) await logRound(round, false);
    void cancelFocusBell();
    setKv(KEY, null); setRound(null);
  }
  function next() {
    if (!round) return;
    const done = round.kind === "focus" ? round.focusDone + 1 : round.focusDone;
    const n = nextRound(round.kind, done);
    begin(n.kind, n.minutes, done);
  }

  const isBreak = round?.kind !== "focus" && !!round;
  const color = isBreak ? t.pillar.joy : picked?.pillar ? t.pillar[picked.pillar] : t.ink;
  const progress = round ? 1 - left / (round.minutes * 60) : 0;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16, paddingHorizontal: 20, gap: 16 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <Label>{round ? (round.kind === "focus" ? `Round ${round.focusDone + 1}` : round.kind === "long_break" ? "Long break" : "Short break") : "Pomodoro"}</Label>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Close"><Feather name="x" size={24} color={t.ink} /></Pressable>
      </Row>

      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16 }}>
        <View style={{ width: 260, height: 260, borderRadius: 130, borderWidth: 10, borderColor: t.sunk, alignItems: "center", justifyContent: "center" }}>
          <View style={{ position: "absolute", bottom: -10, left: -10, right: -10, height: 280 * progress, borderBottomLeftRadius: 140, borderBottomRightRadius: 140, backgroundColor: color + "18" }} />
          <Text style={{ fontFamily: font.mono, fontSize: 64, color: t.ink }}>{mmss(left)}</Text>
          <Muted>{finished ? (round!.kind === "focus" ? "Round done" : "Break over") : isBreak ? "Stand up, water, look far" : round ? "Focus" : "25 minutes"}</Muted>
        </View>
        {picked ? (
          <Row><PillarDot pillar={picked.pillar} /><H2 numberOfLines={2} style={{ textAlign: "center" }}>{picked.title}</H2></Row>
        ) : <Body style={{ color: t.muted }}>No task picked. Just focus.</Body>}
        {round ? <Muted>{round.focusDone} round{round.focusDone === 1 ? "" : "s"} done · long break after {POMODORO.roundsBeforeLong}</Muted> : null}
      </View>

      {!round ? (
        <View style={{ gap: 10 }}>
          {candidates.length ? (
            <>
              <Label>Work on</Label>
              <Row style={{ flexWrap: "wrap" }}>
                <Chip label="Nothing specific" selected={!pickedId} onPress={() => setPickedId(null)} />
                {candidates.map((c) => <Chip key={c.id} label={c.title.length > 28 ? c.title.slice(0, 27) + "…" : c.title} selected={pickedId === c.id} onPress={() => setPickedId(c.id)} />)}
              </Row>
            </>
          ) : null}
          <Button title="Start 25 minutes" onPress={() => begin("focus", POMODORO.focus, 0)} />
        </View>
      ) : finished ? (
        <Row gap={8}>
          <Button title="Stop" kind="secondary" style={{ flex: 1 }} onPress={() => void stop()} />
          <Button title={round.kind === "focus" ? `Start ${nextRound("focus", round.focusDone + 1).minutes}-min break` : "Next round"} style={{ flex: 2 }} onPress={next} />
        </Row>
      ) : (
        <Row gap={8}>
          <Button title={isBreak ? "Skip break" : "Stop"} kind="secondary" style={{ flex: 1 }} onPress={() => (isBreak ? (void cancelFocusBell(), begin("focus", POMODORO.focus, round.focusDone)) : void stop())} />
        </Row>
      )}
    </View>
  );
}
