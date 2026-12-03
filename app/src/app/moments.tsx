import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { Body, Card, Empty, H1, H2, Muted, PillarDot, Row, Screen } from "../components/ui";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { hhmm } from "../lib/logic";
import { useTheme } from "../lib/theme";
import type { Item } from "../lib/types";

/** Moments Magnus kept from Chat (things you asked it to note), newest first, by day. */
export default function Moments() {
  const t = useTheme();
  const { data, loading, refresh } = useCached<{ items: Item[] }>("moments", () => api.items({ type: "moment" }), ["items"]);
  const moments = (data?.items ?? []).filter((i) => !i.deleted_at).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const days = groupByDay(moments);

  return (
    <Screen
      header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>Moments</H1>
      <Muted>Things you asked Magnus to note in Chat. Tap one to edit it. Longer thoughts about your day live in your Journal.</Muted>
      {days.map(([day, items]) => (
        <View key={day} style={{ gap: 8 }}>
          <H2>{day}</H2>
          <Card>
            {items.map((m) => (
              <Pressable key={m.id} onPress={() => router.push(`/item/${m.id}`)} style={{ paddingVertical: 6, gap: 2 }} accessibilityRole="button">
                <Row><PillarDot pillar={m.pillar} /><Body style={{ flex: 1 }}>{m.title}</Body><Muted>{hhmm(new Date(m.created_at))}</Muted></Row>
                {m.original_text && m.original_text !== m.title ? <Muted numberOfLines={3} style={{ fontStyle: "italic" }}>“{m.original_text}”</Muted> : null}
              </Pressable>
            ))}
          </Card>
        </View>
      ))}
      {!moments.length ? <Empty title="No moments yet" line="Say “note this: …” or “yaad rakhna …” in Chat and Magnus keeps it here." /> : null}
    </Screen>
  );
}

function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const key = (x: Date) => x.toDateString();
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  if (key(d) === key(now)) return "Today";
  if (key(d) === key(yest)) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

function groupByDay(items: Item[]): [string, Item[]][] {
  const out = new Map<string, Item[]>();
  for (const i of items) {
    const k = dayLabel(i.created_at);
    out.set(k, [...(out.get(k) ?? []), i]);
  }
  return [...out.entries()];
}
