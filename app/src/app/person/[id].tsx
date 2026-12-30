import { router, useLocalSearchParams } from "expo-router";
import React, { useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, View } from "react-native";
import { Icon, type IconName } from "../../components/Icon";
import { ItemRow } from "../../components/ItemRow";
import { friendlyError, pickPictures } from "../../components/BoardBits";
import { Avatar, BackBar, Body, Button, Card, Chip, Field, H1, Label, Muted, NavRow, Panel, Row, Screen, Section } from "../../components/ui";
import { api } from "../../lib/api";
import { emit } from "../../lib/bus";
import { birthdayLine, likesOf, tripWhen, type PlannedTrip } from "../../lib/learn";
import { ymd } from "../../lib/logic";
import { pickDate } from "../../lib/pickTime";
import { useCached } from "../../lib/hooks";
import { saveText, withWaitingText } from "../../lib/sync";
import { useTheme } from "../../lib/theme";
import { useAutosave } from "../../lib/useAutosave";
import { type Item, type Person, type PersonRole } from "../../lib/types";

type Data = { person: Person; trips?: PlannedTrip[]; items: (Item & { role: PersonRole })[] };
const ORDER: PersonRole[] = ["wants", "for", "with", "owed_by", "about", "seen"];
const HEADING: Record<PersonRole, string> = { wants: "Wants", for: "For them", with: "With them", owed_by: "They owe you", about: "About them", seen: "Has seen" };

const ROLE_ICON: Record<PersonRole, IconName> = { wants: "gift", for: "hand-heart", with: "users", owed_by: "hand-coins", about: "note", seen: "eye" };

export default function PersonScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, setData, loading, refresh } = useCached<Data>(`person.${id}`, () => api.person(id), ["items", "people"]);
  const [merging, setMerging] = useState(false);
  const [editing, setEditing] = useState(false);
  const [liking, setLiking] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const today = ymd(new Date());
  const others = useCached<{ people: Person[] }>("people", () => api.people(), ["people"]);
  const path = `/v1/people/${id}`;
  const p = useMemo(() => (data?.person ? withWaitingText(path, data.person) : undefined), [data, path]);
  // Everything in the form saves itself.
  const form = useAutosave({ name: p?.name ?? "", relation: p?.relation ?? "", aliases: p?.aliases.join(", ") ?? "", notes: p?.notes ?? "" }, (w) => {
    const patch: Partial<Pick<Person, "name" | "relation" | "aliases" | "notes">> = {};
    if (w.name?.trim()) patch.name = w.name.trim();
    if (w.relation !== undefined) patch.relation = w.relation.trim() || null;
    if (w.aliases !== undefined) patch.aliases = w.aliases.split(",").map((a) => a.trim()).filter(Boolean);
    if (w.notes !== undefined) patch.notes = w.notes.trim() || null;
    if (!Object.keys(patch).length) return;
    setData((d) => (d ? { ...d, person: { ...d.person, ...patch } } : d));
    return saveText(path, patch);
  }, () => emit("people"));

  /** One thing changed on the page itself, without opening the form. */
  async function set1(b: Parameters<typeof api.updatePerson>[1]) {
    try { await form.flush(); await api.updatePerson(id, b); emit("people"); await refresh(); }
    catch (e) { Alert.alert("Couldn't save that", friendlyError(e)); }
  }
  const likes = likesOf(p?.tastes ?? null);
  async function addLike() {
    const v = liking?.trim();
    setLiking(null);
    if (v) await set1({ tastes: [...likes, v].join("; ") });
  }
  function dropLike(l: string) {
    Alert.alert(`Remove "${l}"?`, undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => void set1({ tastes: likes.filter((x) => x !== l).join("; ") || null }) },
    ]);
  }
  async function pickBirthday() {
    const d = await pickDate(new Date(`${(p?.birthday ?? "1990-01-01").replace(/^1904/, "1990")}T12:00:00`));
    if (!d) return;
    const day = ymd(d);
    // Most people know the day and not the year: without it, no age is shown.
    Alert.alert(`Born in ${day.slice(0, 4)}?`, "If you don't know the year, only the day is kept.", [
      { text: "Don't know", onPress: () => void set1({ birthday: `1904${day.slice(4)}` }) },
      { text: "Yes", onPress: () => void set1({ birthday: day }) },
    ]);
  }
  async function photo(change: () => Promise<unknown>) {
    setPhotoBusy(true);
    try { await change(); emit("people"); await refresh(); }
    catch (e) { Alert.alert("Couldn't change the photo", friendlyError(e)); }
    finally { setPhotoBusy(false); }
  }
  async function newPhoto() {
    const [uri] = await pickPictures(1, p?.photo ? "Change the photo" : "Add a photo", "Only you and Magnus see it.");
    if (uri) await photo(() => api.setPersonPhoto(id, uri));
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
      { text: "Merge", onPress: () => void form.flush().then(() => api.mergePerson(id, other.id)).then(() => { emit("people", "items"); router.replace({ pathname: "/person/[id]", params: { id: other.id } }); }) },
    ]);
  }

  return (
    <Screen
      header={<BackBar />}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <Row gap={16}>
        <Pressable onPress={() => void newPhoto()} disabled={photoBusy || !p} accessibilityRole="button" accessibilityLabel={p?.photo ? "Change the photo" : "Add a photo"}>
          <Avatar person={p ?? { name: "?" }} size={96} />
          <View style={{ position: "absolute", right: -2, bottom: -2, width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: t.action, borderWidth: 2, borderColor: t.bg }}>
            {photoBusy ? <ActivityIndicator size="small" color={t.actionInk} /> : <Icon name="camera" size={17} color={t.actionInk} />}
          </View>
        </Pressable>
        <View style={{ flex: 1 }}>
          <H1>{p?.name ?? "Person"}</H1>
          <Muted>{[p?.relation, p?.aliases.length ? `also ${p.aliases.join(", ")}` : null].filter(Boolean).join(" · ") || "Who are they to you? Tap Edit."}</Muted>
        </View>
        <Button small kind="ghost" title={editing ? "Done" : "Edit"} onPress={() => setEditing(!editing)} />
      </Row>
      {editing ? (
      <Card>
        <Field label="Name" {...form.box("name")} maxLength={80} />
        <Field label="Who they are to you" {...form.box("relation")} maxLength={60} placeholder="wife, brother, friend…" />
        <Field label="Also called" {...form.box("aliases")} hint="Comma separated. Magnus matches any of these." />
        <Field label="Notes" {...form.box("notes")} maxLength={2000} hint={form.hint} multiline />
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          {p?.photo ? <Button kind="ghost" title="Remove photo" onPress={() => void photo(() => api.removePersonPhoto(id))} /> : null}
          <Button kind="ghost" title="Forget person" onPress={remove} />
        </Row>
      </Card>
      ) : null}
      <Panel tone="mind" icon="user" title="About them">
        <Label>Birthday</Label>
        <Row><Chip icon="calendar-dots" label={p?.birthday ? birthdayLine(p.birthday, today) : "Add birthday"} onPress={() => void pickBirthday()} /></Row>
        <Label>Likes</Label>
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          {likes.map((l) => <Chip key={l} label={l} onPress={() => dropLike(l)} />)}
          {liking == null ? <Chip icon="plus" label="Add" onPress={() => setLiking("")} /> : null}
        </Row>
        {liking != null ? <Field value={liking} onChangeText={setLiking} autoFocus maxLength={80} placeholder="Jasmine tea" onSubmitEditing={() => void addLike()} onBlur={() => void addLike()} /> : null}
        {p?.notes ? <><Label>Notes</Label><Body>{p.notes}</Body></> : null}
      </Panel>
      {data?.trips?.length ? (
        <Panel tone="mind" icon="airplane-tilt" title="Trips together">
          {data.trips.map((x) => <NavRow key={x.id} icon="map-pin" tone="mind" label={x.place} line={tripWhen(x, today)} onPress={() => router.push(`/trip-plan/${x.id}`)} />)}
        </Panel>
      ) : null}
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
