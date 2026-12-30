import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, RefreshControl } from "react-native";
import { friendlyError } from "../../components/BoardBits";
import { BackBar, Button, Chip, Field, H1, Label, Muted, NavRow, Panel, Row, Screen } from "../../components/ui";
import { api } from "../../lib/api";
import { emit } from "../../lib/bus";
import { useCached } from "../../lib/hooks";
import { tripWhen, type PlannedTrip } from "../../lib/learn";
import { ymd } from "../../lib/logic";
import { pickDate } from "../../lib/pickTime";
import { refreshItems } from "../../lib/sync";
import type { Person } from "../../lib/types";
import { spanLabel } from "../../lib/weekBook";

/** A trip still to come. Whatever is filled in here, Magnus plans with; nothing on it is required. */
export default function TripPlan() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, loading, offline, error, refresh } = useCached<PlannedTrip>(`trip.${id}`, () => api.plannedTrip(id), ["trips"]);
  const everyone = useCached<{ people: Person[] }>("people", () => api.people(), ["people"]);
  const [note, setNote] = useState("");
  const [place, setPlace] = useState("");
  const [dirty, setDirty] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const today = ymd(new Date());
  useEffect(() => { if (data && !dirty) { setNote(data.note ?? ""); setPlace(data.place); } }, [data, dirty]);

  async function save(b: Parameters<typeof api.updateTrip>[1]): Promise<boolean> {
    setBusy(true);
    try {
      await api.updateTrip(id, b);
      await refresh();
      emit("trips", "people");
      // Things to do there moved to the new first day: the phone's own reminders follow.
      if (b.startsOn !== undefined) void refreshItems().catch(() => {});
      return true;
    } catch (e) { Alert.alert("Couldn't save that", friendlyError(e)); return false; }
    finally { setBusy(false); }
  }
  async function pick(which: "from" | "to") {
    if (!data) return;
    const start = (which === "to" ? data.ends_on ?? data.starts_on : data.starts_on) ?? (data.month ? `${data.month}-01` : today);
    const d = await pickDate(new Date(`${start}T12:00:00`));
    if (!d) return;
    const day = ymd(d);
    if (which === "to") await save(data.starts_on ? { endsOn: day } : { startsOn: day, endsOn: day });
    // A first day after the last one starts the span again.
    else await save({ startsOn: day, ...(data.ends_on && data.ends_on < day ? { endsOn: null } : {}) });
  }
  function toggle(p: string) {
    const now = (data?.people ?? []).map((x) => x.id);
    void save({ people: now.includes(p) ? now.filter((x) => x !== p) : [...now, p] });
  }
  async function addPerson() {
    if (name.trim() && await save({ addPerson: name.trim() })) { setName(""); setAdding(false); }
  }
  function remove() {
    Alert.alert("Not going any more?", "The trip goes. Things you saved for it stay on your lists.", [
      { text: "Keep it", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => void api.deleteTrip(id).then(() => { emit("trips"); router.back(); }).catch((e) => Alert.alert("Couldn't remove it", friendlyError(e))) },
    ]);
  }

  if (!data) return <Screen header={<BackBar />}><Muted>{offline ? "You're offline. This opens once you're back." : error ?? "Loading…"}</Muted></Screen>;
  const going = new Set(data.people.map((p) => p.id));
  // Whoever is going first, then the people closest to them.
  const people = [...data.people, ...(everyone.data?.people ?? []).filter((p) => !going.has(p.id)).sort((a, b) => Number(!!b.relation) - Number(!!a.relation)).slice(0, 8)];
  return (
    <Screen header={<BackBar />} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <H1>{data.place}</H1>
      <Muted>{[tripWhen(data, today), "Fill in what you know. Magnus plans with it."].filter(Boolean).join(" · ")}</Muted>
      <Panel tone="mind" icon="calendar-dots" title="Which days">
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          <Chip icon="calendar-dots" label={data.starts_on ? spanLabel(data.starts_on, data.starts_on) : "First day"} selected={!!data.starts_on} onPress={() => void pick("from")} />
          <Muted>to</Muted>
          <Chip icon="calendar-dots" label={data.ends_on ? spanLabel(data.ends_on, data.ends_on) : "Last day"} selected={!!data.ends_on} onPress={() => void pick("to")} />
        </Row>
      </Panel>
      <Panel tone="mind" icon="users" title="Who's going">
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          {people.map((p) => <Chip key={p.id} label={p.name} selected={going.has(p.id)} onPress={() => toggle(p.id)} />)}
          {!adding ? <Chip icon="plus" label="Someone else" onPress={() => setAdding(true)} /> : null}
        </Row>
        {adding ? (
          <>
            <Field value={name} onChangeText={setName} placeholder="Name" autoFocus maxLength={80} onSubmitEditing={() => void addPerson()} />
            <Button small title="Add" disabled={!name.trim()} busy={busy} onPress={() => void addPerson()} style={{ alignSelf: "flex-start" }} />
          </>
        ) : null}
      </Panel>
      <Panel tone="mind" icon="note" title="Plans">
        <Field value={note} onChangeText={(v) => { setNote(v); setDirty(true); }} multiline maxLength={2000} placeholder="Where you'll stay, what you want to see, what it's for" style={{ minHeight: 88, textAlignVertical: "top" }} />
        <Label>Where</Label>
        <Field value={place} onChangeText={(v) => { setPlace(v); setDirty(true); }} maxLength={80} />
        {dirty ? <Button small title="Save" busy={busy} disabled={!place.trim()} style={{ alignSelf: "flex-start" }}
          onPress={() => void save({ note: note.trim() || null, place: place.trim() }).then((ok) => { if (ok) setDirty(false); })} /> : null}
      </Panel>
      {data.items.length ? (
        <Panel tone="mind" icon="list-checks" title="To do for this trip" line={data.starts_on ? null : "These come back on your first day, once you add it."}>
          {data.items.map((i) => <NavRow key={i.id} icon={i.status === "done" ? "check-circle" : "list-checks"} tone="mind" label={i.title} line={i.status === "done" ? "Done" : null} onPress={() => router.push(`/item/${i.id}`)} />)}
        </Panel>
      ) : null}
      <Button kind="ghost" small title="Not going any more" onPress={remove} style={{ alignSelf: "flex-start" }} />
    </Screen>
  );
}
