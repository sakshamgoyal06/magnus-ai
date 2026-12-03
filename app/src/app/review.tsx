import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Big, Body, Button, Card, H1, H2, Label, Muted, PillarDot, Row, Screen } from "../components/ui";
import { dropItem, markDone, moveToSomeday } from "../lib/actions";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { PILLAR_LABEL, PILLARS, useTheme } from "../lib/theme";
import type { Item, Week } from "../lib/types";
import { MoodStrip } from "../components/Journal";
import { journalApi, type Patterns } from "../lib/journal";

type Deck = { kind: "wins"; done: Item[] } | { kind: "journal"; p: Patterns } | { kind: "someday"; item: Item } | { kind: "waiting"; item: Item } | { kind: "moved"; item: Item } | { kind: "end" };

/** Sunday review: one card at a time, about ten, five minutes. Keep, move or let go. */
export default function Review() {
  const t = useTheme();
  const { data } = useCached<Week>("week", () => api.week(), []);
  const journal = useCached<Patterns>("journal.patterns", () => journalApi.patterns(), []);
  const [i, setI] = useState(0);
  const deck = useMemo<Deck[]>(() => {
    if (!data) return [];
    const cards: Deck[] = [{ kind: "wins", done: data.done }];
    if (journal.data?.days.length) cards.push({ kind: "journal", p: journal.data });
    data.moved.slice(0, 3).forEach((item) => cards.push({ kind: "moved", item }));
    data.waiting.slice(0, 3).forEach((item) => cards.push({ kind: "waiting", item }));
    data.someday.slice(0, 5).forEach((item) => cards.push({ kind: "someday", item }));
    cards.push({ kind: "end" });
    return cards;
  }, [data, journal.data]);
  const card = deck[i];
  const next = () => setI((n) => n + 1);

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
      <Pressable onPress={() => router.back()} hitSlop={12}><Feather name="x" size={24} color={t.ink} /></Pressable>
      {deck.length ? <Muted>{Math.min(i + 1, deck.length)} / {deck.length}</Muted> : null}
    </Row>}>
      <H1>Sunday review</H1>
      {!card ? <Muted>Loading the week…</Muted> : null}
      {card?.kind === "wins" ? (
        <Card>
          <Label>Last 7 days</Label>
          <Big>{card.done.length}</Big>
          <Body>things done.</Body>
          {PILLARS.map((p) => {
            const n = card.done.filter((d) => d.pillar === p).length;
            return n ? <Row key={p}><PillarDot pillar={p} /><Body>{PILLAR_LABEL[p]}: {n}</Body></Row> : null;
          })}
          {card.done.slice(0, 5).map((d) => <Muted key={d.id}>✓ {d.title}</Muted>)}
          <Button title="Next" onPress={next} />
        </Card>
      ) : null}
      {card?.kind === "journal" ? (
        <Card edge={t.pillar.joy}>
          <Label>Your week, from the journal</Label>
          <MoodStrip days={card.p.days} />
          {card.p.weekly ? <Body>{card.p.weekly.text}</Body> : null}
          <Body>{card.p.threads.open} on your mind · {card.p.threads.solved} got past</Body>
          <Button title="Next" onPress={next} />
          <Button kind="ghost" title="See threads" onPress={() => router.push("/threads")} />
        </Card>
      ) : null}
      {card && (card.kind === "someday" || card.kind === "moved" || card.kind === "waiting") ? (
        <Card edge={card.item.pillar ? t.pillar[card.item.pillar] : undefined}>
          <Label>{card.kind === "someday" ? "From Someday" : card.kind === "moved" ? `Moved ${card.item.moved_count} times` : "Waiting on"}</Label>
          <H2>{card.item.title}</H2>
          {card.item.person ? <Muted>{card.item.person}</Muted> : null}
          <View style={{ gap: 8 }}>
            {card.kind === "waiting" ? (
              <>
                <Button title="Got it, close it" onPress={() => { void markDone(card.item); next(); }} />
                <Button kind="secondary" title="Still waiting" onPress={next} />
              </>
            ) : (
              <>
                <Button title={card.kind === "someday" ? "Bring back this week" : "Keep"} onPress={() => { if (card.kind === "someday") void moveToSomeday(card.item.id, false); next(); }} />
                {card.kind === "moved" ? <Button kind="secondary" title="Someday" onPress={() => { void moveToSomeday(card.item.id); next(); }} /> : <Button kind="secondary" title="Leave in Someday" onPress={next} />}
              </>
            )}
            <Button kind="ghost" title="Let go" onPress={() => { void dropItem(card.item.id, "let go in Sunday review"); next(); }} />
          </View>
        </Card>
      ) : null}
      {card?.kind === "end" ? (
        <Card>
          <H2>That's the week</H2>
          <Body>Check your focus goals still feel right for the coming week.</Body>
          <Button title="Look at goals" kind="secondary" onPress={() => router.replace("/goals")} />
          <Button title="Done" onPress={() => router.back()} />
        </Card>
      ) : null}
    </Screen>
  );
}
