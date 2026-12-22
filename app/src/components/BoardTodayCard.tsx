import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { boardApi, planLine, type BoardCard } from "../lib/board";
import { useCached } from "../lib/hooks";
import { request } from "../lib/api";
import { font, useTheme } from "../lib/theme";
import { CardPicture } from "./BoardBits";
import { Body, Button, Card, Field, Label, Mono, Row } from "./ui";

/**
 * One card from the Board on Today: the picture, its if-then line, and Did a step / Not today.
 * Nothing shows when there are no cards, in minimum viable day mode, or once it's answered today.
 */
export function BoardTodayCard() {
  const t = useTheme();
  const { data, setData } = useCached<{ card: BoardCard | null }>("board.today", () => boardApi.today(), ["board", "today"]);
  const [stepOpen, setStepOpen] = useState(false);
  const [step, setStep] = useState("");
  const card = data?.card;
  if (!card) return null;

  const answer = (action: "did" | "not_today", words?: string) => {
    setData({ card: null }); // off Today until tomorrow
    // Not through the outbox: a Board tap must never hold up captures waiting behind it.
    void request(`/v1/board/cards/${card.id}/today`, { method: "POST", json: { action, step: words?.trim() || null } }).catch(() => {});
  };
  const line = planLine(card.woop);
  const g = card.goal;

  return (
    <Card style={{ padding: 0, overflow: "hidden", gap: 0 }}>
      <Pressable onPress={() => router.push({ pathname: "/board/[id]", params: { id: card.id } })} accessibilityRole="button" accessibilityLabel={`Open ${card.title} on your board`}>
        <CardPicture card={card} rounded={0} style={{ height: card.imageUrl || card.image_path ? 150 : 84 }} />
      </Pressable>
      <View style={{ padding: 16, gap: 8 }}>
        <Row style={{ justifyContent: "space-between" }}>
          <Label>From your board</Label>
          {g?.target ? <Mono>{g.current ?? 0} / {g.target}{g.unit ? ` ${g.unit}` : ""}</Mono> : null}
        </Row>
        <Text style={{ fontFamily: font.heading, fontSize: 19, lineHeight: 26, color: t.ink }}>{card.title}</Text>
        {line ? <Body>{line}</Body> : <Body style={{ color: t.muted }}>No plan yet. Open it to add one in two taps.</Body>}
        {stepOpen ? (
          <View style={{ gap: 8 }}>
            <Field value={step} onChangeText={setStep} placeholder="What did you do? (optional)" maxLength={300} />
            <Row gap={8}>
              <Button title="Save" style={{ flex: 1 }} onPress={() => answer("did", step)} />
              <Button title="Cancel" kind="ghost" onPress={() => setStepOpen(false)} />
            </Row>
          </View>
        ) : (
          <Row gap={8}>
            <Button title="Did a step" style={{ flex: 1 }} onPress={() => setStepOpen(true)} />
            <Button title="Not today" kind="secondary" style={{ flex: 1 }} onPress={() => answer("not_today")} />
          </Row>
        )}
      </View>
    </Card>
  );
}
