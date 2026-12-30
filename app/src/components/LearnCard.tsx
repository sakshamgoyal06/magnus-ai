import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, View } from "react-native";
import { api } from "../lib/api";
import { emit, useTopic } from "../lib/bus";
import { getKv } from "../lib/db";
import { personAsk, tripAsk, tripWhen, type LearnCard, type LikesAsk, type PlannedTrip } from "../lib/learn";
import { ymd } from "../lib/logic";
import type { Person } from "../lib/types";
import { friendlyError } from "./BoardBits";
import { Tile } from "./Icon";
import { Avatar, Body, Button, Muted, Row } from "./ui";

/** A trip Magnus kept, someone he doesn't know yet, and what he wondered about them: a row each, all optional. */
export function LearnCardBody({ card, captureId, onCard }: { card: LearnCard; captureId: string | null; onCard?: (c: LearnCard) => void }) {
  useTopic("people", "trips"); // filled in on their own pages: show it here when they come back
  const today = ymd(new Date());
  return (
    <View style={{ gap: 4 }}>
      {card.trips.map((sent) => {
        const t = getKv<PlannedTrip>(`trip.${sent.id}`) ?? sent;
        const ask = tripAsk(t);
        return (
          <Line key={t.id} left={<Tile name="airplane-tilt" tone="mind" size={40} />}
            title={[t.place, tripWhen(t, today)].filter(Boolean).join(" · ")} line={ask ?? `With ${t.people.map((p) => p.name).join(", ")}`}
            right={<Button small kind="secondary" title={ask ? "Add" : "Open"} onPress={() => router.push(`/trip-plan/${t.id}`)} />} />
        );
      })}
      {card.people.map((sent) => {
        const p = getKv<{ person: Person }>(`person.${sent.id}`)?.person ?? sent;
        const known = "photo" in p && !!(p.photo || p.birthday);
        return (
          <Line key={p.id} left={<Avatar person={p} size={40} />} title={p.name}
            line={known ? p.relation : personAsk(p)}
            right={<Button small kind="secondary" title={known ? "Open" : "Add"} onPress={() => router.push(`/person/${p.id}`)} />} />
        );
      })}
      {card.likes.map((l) => <Likes key={`${l.personId}.${l.text}`} ask={l} captureId={captureId} onCard={onCard} />)}
    </View>
  );
}

function Likes({ ask, captureId, onCard }: { ask: LikesAsk; captureId: string | null; onCard?: (c: LearnCard) => void }) {
  const [busy, setBusy] = useState(false);
  async function answer(a: LikesAsk["answer"]) {
    if (!captureId) return;
    setBusy(true);
    try {
      const { card } = await api.answerLike(captureId, { personId: ask.personId, text: ask.text, answer: a });
      onCard?.(card);
      emit("people");
    } catch (e) { Alert.alert("Couldn't save that", friendlyError(e)); }
    finally { setBusy(false); }
  }
  const said = `${ask.name} likes ${ask.text}`;
  return (
    <Line left={<Tile name="hand-heart" tone="mind" size={40} />} title={ask.answer ? said : `${said}?`}
      line={ask.answer === "yes" ? `Added to ${ask.name}` : ask.answer === "no" ? "Okay, not saved" : "Just my guess"}
      right={ask.answer ? <Button small kind="ghost" title="Undo" busy={busy} onPress={() => void answer(null)} /> : (
        <Row gap={6}>
          <Button small kind="secondary" title="Yes" disabled={busy} onPress={() => void answer("yes")} />
          <Button small kind="ghost" title="No" disabled={busy} onPress={() => void answer("no")} />
        </Row>
      )} />
  );
}

function Line({ left, title, line, right }: { left: React.ReactNode; title: string; line: string | null; right: React.ReactNode }) {
  return (
    <Row gap={12} style={{ minHeight: 56 }}>
      {left}
      <View style={{ flex: 1 }}><Body>{title}</Body>{line ? <Muted>{line}</Muted> : null}</View>
      {right}
    </Row>
  );
}
