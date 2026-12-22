import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "../components/Icon";
import { itemIcon } from "../components/ItemRow";
import { Body, Button, Chip, H2, IconButton, Label, Muted, Row } from "../components/ui";
import { emit } from "../lib/bus";
import { cachedItem, cachedItems, getKv, setKv } from "../lib/db";
import { useNow } from "../lib/hooks";
import { mmss, nextRound, POMODORO, type RoundKind } from "../lib/logic";
import { cancelFocusBell, scheduleFocusBell } from "../lib/notify";
import { call, newId } from "../lib/sync";
import { font, tabular, useTheme, type Pillar } from "../lib/theme";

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

const DIAL = 280;
const BAND = 22;

/** The time left, as a band of the task's dye that shortens towards the top. */
function Dial({ left, color, track }: { left: number; color: string; track: string }) {
  const r = (DIAL - BAND) / 2;
  const around = 2 * Math.PI * r;
  const c = DIAL / 2;
  return (
    <Svg width={DIAL} height={DIAL} style={{ position: "absolute" }}>
      <Circle cx={c} cy={c} r={r} stroke={track} strokeWidth={BAND} fill="none" />
      {left > 0 ? <Circle cx={c} cy={c} r={r} stroke={color} strokeWidth={BAND} fill="none" strokeDasharray={`${around * left} ${around}`} transform={`rotate(-90 ${c} ${c})`} /> : null}
    </Svg>
  );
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
  const color = isBreak ? t.dye.joy : picked?.pillar ? t.dye[picked.pillar] : t.ink;
  const progress = round ? 1 - left / (round.minutes * 60) : 0;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16, paddingHorizontal: 20, gap: 16 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <Row gap={10}><Icon name={isBreak ? "coffee" : "timer"} size={24} /><H2>{round ? (round.kind === "focus" ? `Round ${round.focusDone + 1}` : round.kind === "long_break" ? "Long break" : "Short break") : "Pomodoro"}</H2></Row>
        <IconButton icon="x" label="Close" size={24} onPress={() => router.back()} style={{ marginRight: -10 }} />
      </Row>

      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16 }}>
        <View style={{ width: DIAL, height: DIAL, alignItems: "center", justifyContent: "center" }}>
          <Dial left={round ? 1 - progress : 1} color={color} track={t.raised} />
          {picked?.pillar && !isBreak ? <Icon name={picked.pillar} size={34} color={t.pillar[picked.pillar]} /> : <Icon name={isBreak ? "coffee" : "timer"} size={34} color={t.muted} />}
          <Text style={{ fontFamily: font.headingBold, fontSize: 60, lineHeight: 72, letterSpacing: -1, color: t.ink, ...tabular }}>{mmss(left)}</Text>
          <Muted style={{ fontSize: 16 }}>{finished ? (round!.kind === "focus" ? "Round done" : "Break over") : isBreak ? "Stand up, water, look far" : round ? "Focus" : "25 minutes"}</Muted>
        </View>
        {picked ? (
          <H2 numberOfLines={2} style={{ textAlign: "center" }}>{picked.title}</H2>
        ) : <Body style={{ color: t.muted }}>No task picked. Just focus.</Body>}
        {round ? (
          <Row gap={8} style={{ marginTop: 4 }}>
            <View accessible accessibilityLabel={`${round.focusDone} rounds done. Long break after ${POMODORO.roundsBeforeLong}`} style={{ flexDirection: "row", gap: 6 }}>
              {Array.from({ length: POMODORO.roundsBeforeLong }, (_, i) => {
                const filled = i < (round.focusDone && round.focusDone % POMODORO.roundsBeforeLong === 0 && isBreak ? POMODORO.roundsBeforeLong : round.focusDone % POMODORO.roundsBeforeLong);
                return <Icon key={i} name={filled ? "check-circle" : "circle"} size={20} color={filled ? t.ink : t.muted} />;
              })}
            </View>
            <Muted>then a long break</Muted>
          </Row>
        ) : null}
      </View>

      {!round ? (
        <View style={{ gap: 10 }}>
          {candidates.length ? (
            <>
              <Label>Work on</Label>
              <Row style={{ flexWrap: "wrap" }}>
                <Chip label="Nothing specific" selected={!pickedId} onPress={() => setPickedId(null)} />
                {candidates.map((c) => <Chip key={c.id} label={c.title.length > 28 ? c.title.slice(0, 27) + "…" : c.title} icon={itemIcon(c)} selected={pickedId === c.id} onPress={() => setPickedId(c.id)} />)}
              </Row>
            </>
          ) : null}
          <Button icon="play" title="Start 25 minutes" onPress={() => begin("focus", POMODORO.focus, 0)} />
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
