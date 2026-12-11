import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, RefreshControl } from "react-native";
import { Body, Button, Card, Empty, Field, H1, Muted, Row, Screen, Sheet } from "../components/ui";
import { api } from "../lib/api";
import { emit } from "../lib/bus";
import { useCached } from "../lib/hooks";
import { useTheme } from "../lib/theme";
import type { Person } from "../lib/types";

/** The people Magnus knows about: who you watch with, buy for, owe, or talk about. */
export default function People() {
  const t = useTheme();
  const { data, loading, refresh } = useCached<{ people: Person[] }>("people", () => api.people(), ["people"]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [relation, setRelation] = useState("");
  const people = data?.people ?? [];

  async function add() {
    const p = await api.createPerson({ name: name.trim(), relation: relation.trim() || null });
    setName(""); setRelation(""); setAdding(false); emit("people"); void refresh();
    router.push(`/person/${p.id}`);
  }

  return (
    <Screen
      header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <Row style={{ justifyContent: "space-between" }}><H1>People</H1><Button small title="Add" onPress={() => setAdding(true)} /></Row>
      <Muted>Magnus adds people when you mention them, like “my wife hasn't seen it” or “gift for Maa”. Tap one to fix a name or add what they like.</Muted>
      {people.length ? (
        <Card>
          {people.map((p) => (
            <Pressable key={p.id} onPress={() => router.push(`/person/${p.id}`)} style={{ paddingVertical: 8, gap: 2 }} accessibilityRole="button">
              <Body>{p.name}</Body>
              <Muted numberOfLines={1}>{[p.relation, p.aliases.length ? `also ${p.aliases.join(", ")}` : null, p.tastes].filter(Boolean).join(" · ") || "Tap to add details"}</Muted>
            </Pressable>
          ))}
        </Card>
      ) : <Empty title="No one yet" line="Mention someone in Chat and Magnus remembers them." />}
      <Sheet visible={adding} onClose={() => setAdding(false)} title="Add a person">
        <Field label="Name" value={name} onChangeText={setName} autoFocus />
        <Field label="Who they are to you" value={relation} onChangeText={setRelation} placeholder="wife, brother, friend…" />
        <Button title="Add" disabled={!name.trim()} onPress={() => void add()} />
      </Sheet>
    </Screen>
  );
}
