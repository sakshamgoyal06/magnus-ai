import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { api } from "../lib/api";
import { emit } from "../lib/bus";
import { getKv, setKv } from "../lib/db";
import { listMeta } from "../lib/lists";
import { ROLE_LABEL, type Item, type ItemPerson, type Person, type PersonRole } from "../lib/types";
import { Body, Button, Chip, Field, Muted, Panel, Row } from "./ui";

/**
 * Who this is with, for or about. On watch/read-style lists, a "seen" and "wants" toggle for the
 * people you share it with, which is what Together and Recommend run on.
 */
export function PeopleCard({ item }: { item: Item }) {
  const [links, setLinks] = useState<ItemPerson[]>([]);
  const [people, setPeople] = useState<Person[]>(() => getKv<Person[]>("people.all") ?? []);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const media = !!item.list && listMeta(item.list).template === "media";

  useEffect(() => {
    void api.itemPeople(item.id).then((r) => setLinks(r.people)).catch(() => {});
    void api.people().then((r) => { setPeople(r.people); setKv("people.all", r.people); }).catch(() => {});
  }, [item.id]);

  async function set(b: { personId?: string; name?: string; role: PersonRole; remove?: boolean }) {
    try {
      setLinks((await api.setItemPerson(item.id, b)).people);
      emit("items");
    } catch (e) { Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
  }

  // The people you share things with: anyone with a relation, or already linked here; at most four.
  const close = people.filter((p) => p.relation || links.some((l) => l.person_id === p.id)).slice(0, 4);
  const has = (pid: string, role: PersonRole) => links.some((l) => l.person_id === pid && l.role === role);
  const others = links.filter((l) => !(media && (l.role === "seen" || l.role === "wants")));

  // Nothing to show yet: one quiet button, not an empty section.
  if (!others.length && !(media && close.length) && !adding) {
    return <Button small kind="ghost" icon="user" title="Link a person" onPress={() => setAdding(true)} />;
  }

  return (
    <Panel tone="mind" icon="users" title="People">
      {media && close.length ? close.map((p) => (
        <Row key={p.id} gap={8} style={{ flexWrap: "wrap" }}>
          <Body style={{ minWidth: 80 }} onPress={() => router.push(`/person/${p.id}`)}>{p.name}</Body>
          <Chip icon="eye" label="Has seen" selected={has(p.id, "seen")} onPress={() => void set({ personId: p.id, role: "seen", remove: has(p.id, "seen") })} />
          <Chip icon="gift" label="Wants it" selected={has(p.id, "wants")} onPress={() => void set({ personId: p.id, role: "wants", remove: has(p.id, "wants") })} />
        </Row>
      )) : null}
      {others.map((l) => (
        <Row key={`${l.person_id}-${l.role}`} style={{ justifyContent: "space-between" }}>
          <Body onPress={() => router.push(`/person/${l.person_id}`)}>{ROLE_LABEL[l.role]} {l.name}</Body>
          <Button small kind="ghost" title="Remove" onPress={() => void set({ personId: l.person_id, role: l.role, remove: true })} />
        </Row>
      ))}
      {adding ? (
        <View style={{ gap: 6 }}>
          <Field value={name} onChangeText={setName} placeholder="Name" autoFocus />
          <Row style={{ flexWrap: "wrap" }}>
            {(["with", "for", "about", "owed_by"] as PersonRole[]).map((r) => (
              <Chip key={r} label={ROLE_LABEL[r]} onPress={() => { if (name.trim()) { void set({ name: name.trim(), role: r }); setName(""); setAdding(false); } }} />
            ))}
          </Row>
          <Muted>Pick how they're linked.</Muted>
        </View>
      ) : <Button small kind="ghost" icon="user" title="Link a person" onPress={() => setAdding(true)} />}
    </Panel>
  );
}
