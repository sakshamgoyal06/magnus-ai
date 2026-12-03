import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { Body, Button, Card, Chip, Field, H1, Label, Muted, Row, Screen } from "../../components/ui";
import { emit } from "../../lib/bus";
import {
  ENERGY_LABELS, journalApi, localEntryById, MOOD_LABELS, moodColor, patchLocalEntry, removeLocal, type JournalEntry,
} from "../../lib/journal";
import { useTheme } from "../../lib/theme";

const join = (a: string[]) => a.join(", ");
const split = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** One entry: your words as you said them, and everything Magnus pulled out, all editable. */
export default function EntryScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const cached = localEntryById(id);
  const [entry, setEntry] = useState<JournalEntry | null>(cached?.view?.entry ?? null);
  const [threads, setThreads] = useState<{ id: string; title: string; status: string; quote: string | null }[]>([]);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    journalApi.entry(id).then((r) => { setEntry(r.entry); setThreads(r.threads); }).catch(() => {});
  }, [id]);
  useEffect(() => {
    if (!entry) return;
    setForm({
      summary: entry.summary ?? "", wins: join(entry.wins), struggles: join(entry.struggles), themes: join(entry.themes),
      feelings: join(entry.feelings), gratitude: join(entry.gratitude), people: join(entry.people),
    });
  }, [entry?.id, entry?.edited_at]);

  if (!entry) return <Screen header={<Back />}><Muted>Loading…</Muted></Screen>;

  async function save(patch: Partial<JournalEntry>) {
    setSaving(true);
    try {
      const e = await journalApi.edit(id, patch);
      setEntry(e); patchLocalEntry(e); emit("journal");
    } catch (err) { Alert.alert("Couldn't save", err instanceof Error ? err.message : String(err)); }
    finally { setSaving(false); }
  }

  function saveText() {
    void save({
      summary: form.summary.trim() || null, wins: split(form.wins), struggles: split(form.struggles), themes: split(form.themes),
      feelings: split(form.feelings), gratitude: split(form.gratitude), people: split(form.people),
    });
  }

  function remove() {
    Alert.alert("Delete this entry?", "It's removed from your journal for good.", [
      { text: "Keep" },
      { text: "Delete", style: "destructive", onPress: () => void journalApi.remove(id).then(() => {
        if (entry) removeLocal(entry.client_id); emit("journal"); router.back();
      }).catch((err) => Alert.alert("Couldn't delete", String(err))) },
    ]);
  }

  const words = entry.original_text;
  const set = (k: string) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <Screen header={<Back />}>
      <H1>{new Date(entry.captured_at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</H1>

      <Card edge={moodColor(entry.mood, t.line)}>
        <Label>Your words</Label>
        {words ? <Body selectable>{words}</Body> : null}
        {entry.transcript ? <><Label>Voice note</Label><Body selectable>{entry.transcript}</Body></> : null}
        {!words && !entry.transcript ? <Muted>Just a mood.</Muted> : null}
      </Card>

      <Label>Mood</Label>
      <Row gap={6} style={{ flexWrap: "wrap" }}>
        {MOOD_LABELS.map((l, i) => <Chip key={l} label={l} selected={entry.mood === i - 2} color={moodColor(i - 2, t.line)} onPress={() => void save({ mood: i - 2 })} />)}
      </Row>
      <Label>Energy</Label>
      <Row gap={6} style={{ flexWrap: "wrap" }}>
        {ENERGY_LABELS.map((l, i) => <Chip key={l} label={l} selected={entry.energy === i - 2} onPress={() => void save({ energy: i - 2 })} />)}
      </Row>

      {entry.kind !== "mood" ? (
        <>
          <Field label="Summary" value={form.summary} onChangeText={set("summary")} multiline />
          <Field label="Wins (comma separated)" value={form.wins} onChangeText={set("wins")} multiline />
          <Field label="What weighed on you" value={form.struggles} onChangeText={set("struggles")} multiline />
          <Field label="Grateful for" value={form.gratitude} onChangeText={set("gratitude")} multiline />
          <Field label="Themes" value={form.themes} onChangeText={set("themes")} />
          <Field label="Feelings" value={form.feelings} onChangeText={set("feelings")} />
          <Field label="People" value={form.people} onChangeText={set("people")} />
          <Button title="Save changes" busy={saving} onPress={saveText} />
        </>
      ) : null}

      {threads.length ? (
        <>
          <Label>Threads</Label>
          <Card>
            {threads.map((th) => (
              <Pressable key={th.id} onPress={() => router.push(`/thread/${th.id}`)} style={{ paddingVertical: 6 }}>
                <Row style={{ justifyContent: "space-between" }}><Body>{th.title}</Body><Muted>{th.status === "solved" ? "Solved" : "Open"}</Muted></Row>
                {th.quote ? <Muted>“{th.quote}”</Muted> : null}
              </Pressable>
            ))}
          </Card>
        </>
      ) : null}

      <View style={{ paddingTop: 8 }}><Button kind="ghost" title="Delete entry" onPress={remove} /></View>
    </Screen>
  );
}

function Back() {
  const t = useTheme();
  return <Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12}><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>;
}
