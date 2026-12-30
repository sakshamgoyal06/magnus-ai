import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { BackBar, Body, Button, Card, Chip, Field, H1, Label, Muted, Row, Screen } from "../../components/ui";
import { DayPhotosCard } from "../../components/ItemPhotos";
import { emit } from "../../lib/bus";
import {
  ENERGY_LABELS, journalApi, localEntryById, MOOD_LABELS, moodIcon, patchLocalEntry, removeLocal, type JournalEntry,
} from "../../lib/journal";
import { saveText, textLanded, withWaitingText } from "../../lib/sync";
import { useTheme } from "../../lib/theme";
import { useAutosave } from "../../lib/useAutosave";

const join = (a: string[]) => a.join(", ");
const split = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** One entry: your words as you said them, and everything Magnus pulled out, all editable. */
export default function EntryScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const cached = localEntryById(id);
  const [entry, setEntry] = useState<JournalEntry | null>(cached?.view?.entry ?? null);
  const path = `/v1/journal/entries/${id}`;
  const [threads, setThreads] = useState<{ id: string; title: string; status: string; quote: string | null }[]>([]);

  useEffect(() => {
    textLanded(path).catch(() => {}).then(() => journalApi.entry(id)).then((r) => { setEntry(r.entry); setThreads(r.threads); }).catch(() => {});
  }, [id, path]);
  const stored = useMemo(() => (entry ? withWaitingText(path, entry) : null), [entry, path]);
  // Everything Magnus pulled out saves itself when it's changed.
  const form = useAutosave({
    summary: stored?.summary ?? "", wins: join(stored?.wins ?? []), struggles: join(stored?.struggles ?? []), themes: join(stored?.themes ?? []),
    feelings: join(stored?.feelings ?? []), gratitude: join(stored?.gratitude ?? []), people: join(stored?.people ?? []),
  }, async (w) => {
    if (!stored) return;
    const { summary, ...lists } = w;
    const patch: Partial<JournalEntry> = Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, split(v ?? "")]));
    if (summary !== undefined) patch.summary = summary.trim() || null;
    const next = { ...stored, ...patch };
    setEntry(next); patchLocalEntry(next);
    await saveText(path, patch);
  }, () => emit("journal"));

  if (!entry) return <Screen header={<Back />}><Muted>Loading…</Muted></Screen>;

  async function save(patch: Partial<JournalEntry>) {
    try {
      await form.flush();
      const e = await journalApi.edit(id, patch);
      setEntry(e); patchLocalEntry(e); emit("journal");
    } catch (err) { Alert.alert("Couldn't save", err instanceof Error ? err.message : String(err)); }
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

  return (
    <Screen header={<Back />}>
      <H1>{new Date(entry.captured_at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</H1>

      <Card>
        <Label>Your words</Label>
        {words ? <Body selectable>{words}</Body> : null}
        {entry.transcript ? <><Label>Voice note</Label><Body selectable>{entry.transcript}</Body></> : null}
        {!words && !entry.transcript ? <Muted>Just a mood.</Muted> : null}
      </Card>

      <DayPhotosCard day={entry.entry_date.slice(0, 10)} written={new Date(entry.captured_at)} />

      <Label>Mood</Label>
      <Row gap={6} style={{ flexWrap: "wrap" }}>
        {MOOD_LABELS.map((l, i) => <Chip key={l} label={l} selected={entry.mood === i - 2} icon={moodIcon(i - 2)} onPress={() => void save({ mood: i - 2 })} />)}
      </Row>
      <Label>Energy</Label>
      <Row gap={6} style={{ flexWrap: "wrap" }}>
        {ENERGY_LABELS.map((l, i) => <Chip key={l} label={l} selected={entry.energy === i - 2} onPress={() => void save({ energy: i - 2 })} />)}
      </Row>

      {entry.kind !== "mood" ? (
        <>
          <Field label="Summary" {...form.box("summary")} maxLength={400} multiline />
          <Field label="Wins (comma separated)" {...form.box("wins")} multiline />
          <Field label="What weighed on you" {...form.box("struggles")} multiline />
          <Field label="Grateful for" {...form.box("gratitude")} multiline />
          <Field label="Themes" {...form.box("themes")} />
          <Field label="Feelings" {...form.box("feelings")} />
          <Field label="People" {...form.box("people")} />
          <Muted>{form.hint}</Muted>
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

      <View style={{ paddingTop: 8 }}><Button kind="ghost" icon="trash" title="Delete entry" onPress={remove} /></View>
    </Screen>
  );
}

function Back() {
  return <BackBar />;
}
