import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { CardPicture, Stamp } from "../../components/BoardBits";
import { Body, Button, Card, Chip, H1, H3, Label, Muted, PillarDot, Row, Screen } from "../../components/ui";
import { api } from "../../lib/api";
import { boardApi, type Board, type BoardCard } from "../../lib/board";
import { useCached } from "../../lib/hooks";
import { font, PILLAR_LABEL, PILLARS, useTheme, type Pillar } from "../../lib/theme";
import type { Goal, Season } from "../../lib/types";

const monthYear = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { month: "short", year: "numeric" }) : "");

export default function BoardScreen() {
  const t = useTheme();
  const { data, loading, offline, error, refresh } = useCached<Board>("board", () => boardApi.board(), ["board"]);
  const goals = useCached<{ goals: Goal[]; season: Season | null }>("goals", () => api.goals());
  const [tab, setTab] = useState<"pillars" | "came_true">("pillars");

  const header = (
    <Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
      <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
      <Button small title="Add picture" icon="+" onPress={() => router.push("/board/add")} />
    </Row>
  );

  const cards = data?.cards ?? [];
  const per = data?.perPillar ?? 3;
  const focusIds = new Set((goals.data?.goals ?? []).filter((g) => g.status === "focus").map((g) => g.id));
  const order: Pillar[] = (goals.data?.season?.pillar_order as Pillar[] | undefined) ?? PILLARS;
  const asks = cards.filter((c) => c.goalDone || c.overdue);

  return (
    <Screen header={header} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <H1>Board</H1>
      {offline ? <Muted>Offline · showing saved copy</Muted> : null}
      {error ? <Muted style={{ color: t.critical }}>{error}</Muted> : null}
      {data && !data.photosReady ? <Muted>Pictures aren't switched on for the server yet. Cards still work; pictures can be added once it is.</Muted> : null}

      <Row gap={8}>
        <Chip label="Pillars" selected={tab === "pillars"} onPress={() => setTab("pillars")} />
        <Chip label={`Came true · ${data?.cameTrue.length ?? 0}`} selected={tab === "came_true"} onPress={() => setTab("came_true")} />
      </Row>

      {tab === "pillars" ? (
        <>
          {asks.map((c) => (
            <Card key={c.id} edge={t.pillar[c.pillar]} onPress={() => router.push({ pathname: "/board/[id]", params: { id: c.id, ask: c.goalDone ? "came_true" : "overdue" } })}>
              <Body style={{ fontFamily: font.bodySemi }}>{c.goalDone ? `${c.title} is done.` : `${c.title}: the date passed.`}</Body>
              <Muted>{c.goalDone ? "Move it to Came true?" : "Push the date, change the plan, or let it go. We ask once."}</Muted>
            </Card>
          ))}

          {data && !cards.length && !data.later.length ? (
            <Card>
              <Body>Pin a picture of something you want this season. Magnus asks two quick questions so it turns into a plan, not just a wish.</Body>
              <Muted>No goal for it yet? Pin it as a dream. You can turn it into a goal later.</Muted>
            </Card>
          ) : null}

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
            {order.map((p) => {
              const mine = cards.filter((c) => c.pillar === p)
                .sort((a, b) => Number(!!b.goal_id && focusIds.has(b.goal_id)) - Number(!!a.goal_id && focusIds.has(a.goal_id)));
              return <PillarTile key={p} pillar={p} cards={mine} per={per} />;
            })}
          </View>

          {data?.later.length ? (
            <View style={{ gap: 8 }}>
              <H3>Later</H3>
              <Muted>Kept for another season. They come back at the season review.</Muted>
              {data.later.map((c) => <CardRow key={c.id} card={c} />)}
            </View>
          ) : null}
        </>
      ) : (
        <View style={{ gap: 12 }}>
          {data?.cameTrue.length ? data.cameTrue.map((c) => (
            <Pressable key={c.id} onPress={() => router.push({ pathname: "/board/[id]", params: { id: c.id } })} accessibilityRole="button" accessibilityLabel={c.title}>
              <CardPicture card={c} style={{ height: 160 }}><Stamp kind={c.came_true_kind} /></CardPicture>
              <Row style={{ marginTop: 6 }}><PillarDot pillar={c.pillar} /><Body style={{ flex: 1 }}>{c.title}</Body><Muted>{monthYear(c.came_true_at)}</Muted></Row>
            </Pressable>
          )) : <Muted>Nothing here yet. When a goal is done, its card moves here.</Muted>}
          {data?.letGo.length ? (
            <View style={{ gap: 8 }}>
              <H3>Let go</H3>
              {data.letGo.map((c) => <CardRow key={c.id} card={c} />)}
            </View>
          ) : null}
        </View>
      )}
    </Screen>
  );
}

function PillarTile({ pillar, cards, per }: { pillar: Pillar; cards: BoardCard[]; per: number }) {
  const t = useTheme();
  const [lead, ...rest] = cards;
  return (
    <View style={{ width: "47.5%", gap: 6 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <Row gap={6}><PillarDot pillar={pillar} /><Label>{PILLAR_LABEL[pillar]}</Label></Row>
        <Text style={{ fontFamily: font.mono, fontSize: 12, color: t.muted }}>{cards.length}/{per}</Text>
      </Row>
      {lead ? (
        <Pressable onPress={() => router.push({ pathname: "/board/[id]", params: { id: lead.id } })} accessibilityRole="button" accessibilityLabel={lead.title}>
          <CardPicture card={lead} style={{ aspectRatio: 3 / 4 }}>
            <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: 8, backgroundColor: "rgba(0,0,0,0.45)" }}>
              <Text numberOfLines={2} style={{ fontFamily: font.bodySemi, fontSize: 13, color: "#FFFFFF" }}>{lead.title}</Text>
              {lead.needsPlan ? <Text style={{ fontFamily: font.body, fontSize: 11, color: "#FFFFFFCC" }}>No plan yet</Text> : null}
            </View>
          </CardPicture>
        </Pressable>
      ) : null}
      <Row gap={6}>
        {rest.map((c) => (
          <Pressable key={c.id} style={{ flex: 1 }} onPress={() => router.push({ pathname: "/board/[id]", params: { id: c.id } })} accessibilityRole="button" accessibilityLabel={c.title}>
            <CardPicture card={c} rounded={10} style={{ aspectRatio: 1 }} />
          </Pressable>
        ))}
        {cards.length < per ? (
          <Pressable
            style={{ flex: 1, aspectRatio: lead ? 1 : 3 / 4, borderRadius: 10, borderWidth: 1, borderStyle: "dashed", borderColor: t.line, alignItems: "center", justifyContent: "center", gap: 4 }}
            onPress={() => router.push({ pathname: "/board/add", params: { pillar } })} accessibilityRole="button" accessibilityLabel={`Add a picture to ${PILLAR_LABEL[pillar]}`}>
            <Feather name="plus" size={18} color={t.muted} />
            {!lead ? <Muted>Add picture</Muted> : null}
          </Pressable>
        ) : null}
        {/* keep thumbnails the same size when the row isn't full */}
        {Array.from({ length: Math.max(0, per - 1 - rest.length - (cards.length < per ? 1 : 0)) }, (_, i) => <View key={i} style={{ flex: 1 }} />)}
      </Row>
    </View>
  );
}

function CardRow({ card }: { card: BoardCard }) {
  return (
    <Pressable onPress={() => router.push({ pathname: "/board/[id]", params: { id: card.id } })} accessibilityRole="button" accessibilityLabel={card.title}>
      <Row gap={12}>
        <CardPicture card={card} rounded={10} style={{ width: 52, height: 52 }} />
        <View style={{ flex: 1 }}>
          <Body numberOfLines={1}>{card.title}</Body>
          <Muted>{PILLAR_LABEL[card.pillar]}{card.goal ? "" : " · dream"}</Muted>
        </View>
      </Row>
    </Pressable>
  );
}
