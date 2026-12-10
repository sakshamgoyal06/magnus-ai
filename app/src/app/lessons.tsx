import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { Body, Card, Empty, H1, Muted, Row, Screen } from "../components/ui";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { listLabel } from "../lib/lists";
import { useTheme } from "../lib/theme";
import { TYPE_LABEL, type ItemType, type Lesson } from "../lib/types";

const place = (list: string | null, type: string | null) => (list ? listLabel(list) : type ? TYPE_LABEL[type as ItemType] ?? type : "somewhere");

/** Every time you moved something, Magnus kept the lesson. Delete one to make Magnus forget it. */
export default function Lessons() {
  const t = useTheme();
  const { data, loading, refresh, setData } = useCached<{ lessons: Lesson[] }>("lessons", () => api.lessons());
  const lessons = data?.lessons ?? [];
  async function forget(id: string) {
    setData({ lessons: lessons.filter((l) => l.id !== id) });
    try { await api.deleteLesson(id); } catch { void refresh(); }
  }
  return (
    <Screen
      header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>What Magnus learned</H1>
      <Muted>Each time you move something, Magnus remembers where things like it go. Forget a lesson if it was a one-off.</Muted>
      {lessons.length ? (
        <Card>
          {lessons.map((l) => (
            <Row key={l.id} style={{ paddingVertical: 8 }} gap={8}>
              <View style={{ flex: 1, gap: 2 }}>
                <Body numberOfLines={2}>“{l.words}”</Body>
                <Muted>{place(l.from_list, l.from_type)} → {place(l.to_list, l.to_type)}</Muted>
              </View>
              <Pressable onPress={() => void forget(l.id)} hitSlop={10} accessibilityLabel="Forget this lesson"><Feather name="x" size={18} color={t.muted} /></Pressable>
            </Row>
          ))}
        </Card>
      ) : <Empty title="Nothing yet" line="Move something Magnus filed and the lesson shows up here." />}
    </Screen>
  );
}
