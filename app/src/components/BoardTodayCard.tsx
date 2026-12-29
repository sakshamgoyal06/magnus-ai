import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { boardApi, planLine, type BoardCard } from "../lib/board";
import { useCached } from "../lib/hooks";
import { request } from "../lib/api";
import { CardPicture } from "./BoardBits";
import { Button, Divider, Field, H3, Mono, Muted, Row } from "./ui";

/**
 * One card from the Board, inside Today's Focus: the picture, its if-then line, and Did a step / Not today.
 * Nothing shows when there are no cards, in minimum viable day mode, or once it's answered today.
 */
export function BoardTodayCard() {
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
    <View style={{ gap: 10 }}>
      <Divider />
      <Pressable onPress={() => router.push({ pathname: "/board/[id]", params: { id: card.id } })} accessibilityRole="button" accessibilityLabel={`Open ${card.title} on your board`}
        style={({ pressed }) => ({ flexDirection: "row", gap: 12, alignItems: "center", opacity: pressed ? 0.7 : 1 })}>
        <CardPicture card={card} rounded={12} style={{ width: 72, height: 72 }} />
        <View style={{ flex: 1 }}>
          <Row style={{ justifyContent: "space-between" }}>
            <Muted>From your board</Muted>
            {g?.target ? <Mono>{g.current ?? 0} / {g.target}{g.unit ? ` ${g.unit}` : ""}</Mono> : null}
          </Row>
          <H3 numberOfLines={1}>{card.title}</H3>
          <Muted numberOfLines={2}>{line ?? "No plan yet. Open it to add one in two taps."}</Muted>
        </View>
      </Pressable>
      {stepOpen ? (
        <View style={{ gap: 8 }}>
          <Field value={step} onChangeText={setStep} placeholder="What did you do? (optional)" maxLength={300} />
          <Row gap={8}>
            <Button small title="Save" style={{ flex: 1 }} onPress={() => answer("did", step)} />
            <Button small title="Cancel" kind="ghost" onPress={() => setStepOpen(false)} />
          </Row>
        </View>
      ) : (
        <Row gap={8}>
          <Button small title="Did a step" kind="secondary" style={{ flex: 1 }} onPress={() => setStepOpen(true)} />
          <Button small title="Not today" kind="ghost" style={{ flex: 1 }} onPress={() => answer("not_today")} />
        </Row>
      )}
    </View>
  );
}
