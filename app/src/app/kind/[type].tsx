import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React from "react";
import { Pressable, RefreshControl } from "react-native";
import { Body, Card, Empty, H1, Muted, Row, Screen } from "../../components/ui";
import { api } from "../../lib/api";
import { useCached } from "../../lib/hooks";
import { useTheme } from "../../lib/theme";
import type { Item } from "../../lib/types";

type Kind = "memory" | "principle" | "question" | "notes";
const COPY: Record<Kind, { title: string; line: string; empty: string }> = {
  memory: { title: "Memories", line: "Facts to keep: where things are, what someone said, numbers you'll need again.", empty: "Say “remember the spare key is with Raju” and Magnus keeps it here." },
  principle: { title: "Principles", line: "Rules you live by and lessons you've learned.", empty: "Say “principle: never reply angry the same day” and it lands here." },
  notes: { title: "Notes", line: "Memories, principles and open questions: things to keep that aren't lists or tasks.", empty: "Say “remember the spare key is with Raju” or “principle: never reply angry” and it lands here." },
  question: { title: "Open questions", line: "Things you're still thinking through. Mark one done when you've settled it.", empty: "Say “I keep wondering whether…” and Magnus keeps the question open here." },
};

const TAG: Record<string, string> = { memory: "Memory", principle: "Principle", question: "Open question" };

/** Memories, principles and open questions: kinds that aren't lists and aren't tasks. "notes" shows all three together. */
export default function KindScreen() {
  const t = useTheme();
  const { type } = useLocalSearchParams<{ type: Kind }>();
  const kind: Kind = type in COPY ? type : "memory";
  const { data, loading, refresh } = useCached<{ items: Item[] }>(`kind.${kind}`, async () => {
    if (kind !== "notes") return api.items({ type: kind });
    const all = await Promise.all((["memory", "principle", "question"] as const).map((k) => api.items({ type: k })));
    return { items: all.flatMap((r) => r.items) };
  }, ["items"]);
  const items = (data?.items ?? []).filter((i) => !i.deleted_at && (i.type !== "question" || i.status !== "done"))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const c = COPY[kind];

  return (
    <Screen
      header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>{c.title}</H1>
      <Muted>{c.line}</Muted>
      {items.length ? (
        <Card>
          {items.map((i) => (
            <Pressable key={i.id} onPress={() => router.push(`/item/${i.id}`)} style={{ paddingVertical: 8, gap: 2 }} accessibilityRole="button">
              {kind === "notes" ? <Muted>{TAG[i.type] ?? i.type}</Muted> : null}
              <Body>{i.title}</Body>
              {i.original_text && i.original_text !== i.title ? <Muted numberOfLines={3} style={{ fontStyle: "italic" }}>“{i.original_text}”</Muted> : null}
            </Pressable>
          ))}
        </Card>
      ) : <Empty title={`No ${c.title.toLowerCase()} yet`} line={c.empty} />}
    </Screen>
  );
}
