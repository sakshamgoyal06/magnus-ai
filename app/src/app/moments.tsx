import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { MomentSheet } from "../components/MomentSheet";
import { BackBar, Body, Card, Empty, H1, H2, IconButton, Muted, PillarMark, Row, Screen } from "../components/ui";
import { PhotoStrip } from "../components/ItemPhotos";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { hhmm } from "../lib/logic";
import { localMoments, withWaitingPhotos } from "../lib/moments";
import { useTheme } from "../lib/theme";
import type { Item } from "../lib/types";

/** Every moment you kept, from the Journal or by asking Magnus in Chat, newest first, by day. */
export default function Moments() {
  const t = useTheme();
  const { data, loading, refresh } = useCached<{ items: Item[] }>("moments", () => api.items({ type: "moment" }), ["items"]);
  const [adding, setAdding] = useState(false);
  // Ones just added show before the server has them.
  const known = new Set(data?.items.map((i) => i.id));
  const moments = [...localMoments().filter((i) => !known.has(i.id)), ...withWaitingPhotos(data?.items ?? [])].filter((i) => !i.deleted_at).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const days = groupByDay(moments);

  return (
    <Screen
      header={<BackBar right={<IconButton icon="plus" label="Add a moment" size={24} onPress={() => setAdding(true)} />} />}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>Moments</H1>
      <Muted>Small things worth keeping. Add one here or in your Journal, or ask Magnus in Chat to note it. Tap one to edit it or add photos.</Muted>
      {days.map(([day, items]) => (
        <View key={day} style={{ gap: 8 }}>
          <H2>{day}</H2>
          <Card>
            {items.map((m) => (
              <Pressable key={m.id} onPress={() => router.push(`/item/${m.id}`)} style={{ paddingVertical: 6, gap: 2 }} accessibilityRole="button">
                <Row><PillarMark pillar={m.pillar} /><Body style={{ flex: 1 }}>{m.title}</Body><Muted>{hhmm(new Date(m.created_at))}</Muted></Row>
                {m.original_text && m.original_text !== m.title ? <Muted numberOfLines={3} style={{ fontStyle: "italic" }}>“{m.original_text}”</Muted> : null}
                <PhotoStrip item={m} />
              </Pressable>
            ))}
          </Card>
        </View>
      ))}
      {!moments.length ? <Empty icon="flower" title="No moments yet" line="Add one with the plus, or say “note this: …” or “yaad rakhna …” in Chat." /> : null}
      <MomentSheet visible={adding} onClose={() => setAdding(false)} />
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
