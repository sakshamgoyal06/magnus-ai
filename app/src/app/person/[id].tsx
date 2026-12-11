import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, View } from "react-native";
import { ItemRow } from "../../components/ItemRow";
import { Button, Card, Field, H1, H3, Muted, Row, Screen } from "../../components/ui";
import { api } from "../../lib/api";
import { emit } from "../../lib/bus";
import { useCached } from "../../lib/hooks";
import { useTheme } from "../../lib/theme";
import { type Item, type Person, type PersonRole } from "../../lib/types";

type Data = { person: Person; items: (Item & { role: PersonRole })[] };
const ORDER: PersonRole[] = ["wants", "for", "with", "owed_by", "about", "seen"];
const HEADING: Record<PersonRole, string> = { wants: "Wants", for: "For them", with: "With them", owed_by: "They owe you", about: "About them", seen: "Has seen" };

export default function PersonScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, loading, refresh } = useCached<Data>(`person.${id}`, () => api.person(id), ["items", "people"]);
  const [form, setForm] = useState({ name: "", relation: "", aliases: "", birthday: "", tastes: "", notes: "" });
  const [dirty, setDirty] = useState(false);
  const p = data?.person;
  useEffect(() => {
    if (p && !dirty) setForm({ name: p.name, relation: p.relation ?? "", aliases: p.aliases.join(", "), birthday: p.birthday ?? "", tastes: p.tastes ?? "", notes: p.notes ?? "" });
  }, [p, dirty]);
  const set = (k: keyof typeof form) => (v: string) => { setForm({ ...form, [k]: v }); setDirty(true); };

  async function save() {
    await api.updatePerson(id, {
      name: form.name.trim(), relation: form.relation.trim() || null,
      aliases: form.aliases.split(",").map((a) => a.trim()).filter(Boolean),
      birthday: /^\d{4}-\d{2}-\d{2}$/.test(form.birthday.trim()) ? form.birthday.trim() : null,
      tastes: form.tastes.trim() || null, notes: form.notes.trim() || null,
    });
    setDirty(false); emit("people"); void refresh();
  }
  function remove() {
    Alert.alert("Forget this person?", "Things linked to them stay, without the link.", [
      { text: "Cancel", style: "cancel" },
      { text: "Forget", style: "destructive", onPress: () => void api.deletePerson(id).then(() => { emit("people"); router.back(); }) },
    ]);
  }

  return (
    <Screen
      header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>{p?.name ?? "Person"}</H1>
      {ORDER.map((role) => {
        const items = (data?.items ?? []).filter((i) => i.role === role);
        return items.length ? (
          <View key={role} style={{ gap: 4 }}>
            <H3>{HEADING[role]}</H3>
            {items.map((i) => <ItemRow key={`${i.id}.${role}`} item={i} />)}
          </View>
        ) : null;
      })}
      <Card>
        <Field label="Name" value={form.name} onChangeText={set("name")} />
        <Field label="Who they are to you" value={form.relation} onChangeText={set("relation")} placeholder="wife, brother, friend…" />
        <Field label="Also called" value={form.aliases} onChangeText={set("aliases")} hint="Comma separated. Magnus matches any of these." />
        <Field label="Birthday" value={form.birthday} onChangeText={set("birthday")} placeholder="YYYY-MM-DD" />
        <Field label="What they like" value={form.tastes} onChangeText={set("tastes")} placeholder="Thrillers, no horror" />
        <Field label="Notes" value={form.notes} onChangeText={set("notes")} multiline />
        <Row gap={8}>
          <Button title="Save" disabled={!dirty || !form.name.trim()} onPress={() => void save()} />
          <Button kind="ghost" title="Forget person" onPress={remove} />
        </Row>
      </Card>
    </Screen>
  );
}
