import { router } from "expo-router";
import React from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { Icon } from "../components/Icon";
import { BackBar, Body, Card, Empty, H1, Muted, Row, Screen } from "../components/ui";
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
      header={<BackBar />}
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
                <Row gap={6}><Muted>{place(l.from_list, l.from_type)}</Muted><Icon name="arrow-right" size={13} color={t.muted} /><Muted style={{ color: t.ink }}>{place(l.to_list, l.to_type)}</Muted></Row>
              </View>
              <Pressable onPress={() => void forget(l.id)} hitSlop={10} accessibilityLabel="Forget this lesson"><Icon name="x" size={18} color={t.muted} /></Pressable>
            </Row>
          ))}
        </Card>
      ) : <Empty icon="graduation-cap" title="Nothing yet" line="Move something Magnus filed and the lesson shows up here." />}
    </Screen>
  );
}
