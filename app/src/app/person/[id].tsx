import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, View } from "react-native";
import { Icon, type IconName } from "../../components/Icon";
import { ItemRow } from "../../components/ItemRow";
import { BackBar, Body, Button, Card, Field, H1, Initial, Muted, Row, Screen, Section } from "../../components/ui";
import { api } from "../../lib/api";
import { emit } from "../../lib/bus";
import { useCached } from "../../lib/hooks";
import { useTheme } from "../../lib/theme";
import { type Item, type Person, type PersonRole } from "../../lib/types";

type Data = { person: Person; items: (Item & { role: PersonRole })[] };
const ORDER: PersonRole[] = ["wants", "for", "with", "owed_by", "about", "seen"];
const HEADING: Record<PersonRole, string> = { wants: "Wants", for: "For them", with: "With them", owed_by: "They owe you", about: "About them", seen: "Has seen" };

const ROLE_ICON: Record<PersonRole, IconName> = { wants: "gift", for: "hand-heart", with: "users", owed_by: "hand-coins", about: "note", seen: "eye" };

export default function PersonScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, loading, refresh } = useCached<Data>(`person.${id}`, () => api.person(id), ["items", "people"]);
  const [form, setForm] = useState({ name: "", relation: "", aliases: "", birthday: "", tastes: "", notes: "" });
  const [dirty, setDirty] = useState(false);
  const [merging, setMerging] = useState(false);
  const others = useCached<{ people: Person[] }>("people", () => api.people(), ["people"]);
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

  /** "Same person as...": this one folds into the other, its name kept as a nickname. */
  function mergeInto(other: Person) {
    Alert.alert(`Same person as ${other.name}?`, `Everything linked to ${p?.name ?? "this person"} moves to ${other.name}, and "${p?.name ?? ""}" becomes one of their nicknames.`, [
      { text: "Cancel", style: "cancel" },
      { text: "Merge", onPress: () => void api.mergePerson(id, other.id).then(() => { emit("people", "items"); router.replace({ pathname: "/person/[id]", params: { id: other.id } }); }) },
    ]);
  }

  return (
    <Screen
      header={<BackBar />}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <Row gap={14}><Initial name={p?.name ?? "?"} size={52} /><View style={{ flex: 1 }}><H1>{p?.name ?? "Person"}</H1>{p?.relation ? <Muted>{p.relation}</Muted> : null}</View></Row>
      {ORDER.map((role) => {
        const items = (data?.items ?? []).filter((i) => i.role === role);
        return items.length ? (
          <View key={role} style={{ gap: 4 }}>
            <Section icon={ROLE_ICON[role]} title={HEADING[role]} />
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
      <Card>
        <Pressable onPress={() => setMerging(!merging)} accessibilityRole="button">
          <Row><Body style={{ flex: 1 }}>Same person as someone else?</Body><Icon name={merging ? "caret-up" : "caret-down"} size={18} color={t.ink} /></Row>
        </Pressable>
        {merging ? (
          <View style={{ gap: 6 }}>
            <Muted>Pick who {p?.name ?? "they"} really is. Nothing is lost: links move over and the name becomes a nickname.</Muted>
            <Row gap={6} style={{ flexWrap: "wrap" }}>
              {(others.data?.people ?? []).filter((o) => o.id !== id).map((o) => (
                <Button key={o.id} small kind="secondary" title={o.name} onPress={() => mergeInto(o)} />
              ))}
            </Row>
          </View>
        ) : null}
      </Card>
    </Screen>
  );
}
