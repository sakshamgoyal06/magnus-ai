import { router } from "expo-router";
import React, { useState } from "react";
import { ActivityIndicator, Alert, Pressable, Text, View } from "react-native";
import { CountedCard } from "./Counted";
import { Icon, MagnusMark } from "./Icon";
import { emit } from "../lib/bus";
import {
  journalApi, moodIcon, moodLabel, undoJournal, type LocalEntry, type Reflection,
} from "../lib/journal";
import type { MoodDay } from "../lib/evening";
import { font, useTheme } from "../lib/theme";
import { Body, Button, Card, Chip, H3, IconButton, Label, Muted, Pill, Row } from "./ui";

/** The last days as weather, one per day: 14, or a week drawn larger. Empty days are just a small dot: no guilt. */
export function MoodStrip({ days, last = 14 }: { days: MoodDay[]; last?: 7 | 14 }) {
  const t = useTheme();
  const byDay = new Map(days.map((d) => [d.day, d]));
  const size = last === 7 ? 26 : 18;
  const cells = Array.from({ length: last }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (last - 1 - i));
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return { key, day: d, row: byDay.get(key) };
  });
  return (
    <View style={{ gap: 6 }}>
      <Row gap={0}>
        {cells.map((c) => (
          <View key={c.key} style={{ flex: 1, alignItems: "center", gap: 4 }}>
            <View style={{ width: size, height: size + 2, alignItems: "center", justifyContent: "center" }}>
              {c.row?.mood != null ? <Icon name={moodIcon(c.row.mood)} size={size} /> : <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: t.line }} />}
            </View>
            <Text style={{ fontFamily: font.bodyMedium, fontSize: 12, color: t.muted }}>{"SMTWTFS"[c.day.getDay()]}</Text>
          </View>
        ))}
      </Row>
    </View>
  );
}

/** What Magnus said back, set apart from your own words. */
export function MagnusSays({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", gap: 10, backgroundColor: t.tone.mind.bg, borderRadius: 14, padding: 12 }}>
      <View style={{ marginTop: 3 }}><MagnusMark size={18} color={t.tone.mind.fg} /></View>
      <Body style={{ flex: 1 }}>{text}</Body>
    </View>
  );
}

/**
 * One entry inside its day: when and how it felt, your words in a line, and what Magnus said. Tapping it opens the
 * whole entry, with its themes. The pencil edits it, the arrow undoes it.
 */
export function EntryInDay({ e }: { e: LocalEntry }) {
  const t = useTheme();
  const [busy, setBusy] = useState<string | null>(null);
  const v = e.view;
  const entry = v?.entry;
  const words = e.words ?? entry?.original_text ?? entry?.transcript;
  const when = new Date(e.createdAt);
  const time = when.toLocaleString(undefined, { hour: "2-digit", minute: "2-digit" });
  const mood = entry?.mood ?? e.mood;

  async function solve(threadId: string) {
    if (!entry) return;
    setBusy(threadId);
    try { await journalApi.solve(threadId, entry.id); emit("journal"); }
    catch (err) { Alert.alert("Couldn't mark it solved", err instanceof Error ? err.message : String(err)); }
    finally { setBusy(null); }
  }

  function undo() {
    Alert.alert("Undo this entry?", "It's removed from your journal, along with any thread it started.", [
      { text: "Keep" },
      { text: "Undo", style: "destructive", onPress: () => void undoJournal(e).catch((err) => Alert.alert("Couldn't undo", String(err))) },
    ]);
  }

  return (
    <Pressable onPress={entry ? () => router.push(`/entry/${entry.id}`) : undefined} accessibilityRole={entry ? "button" : undefined} style={{ gap: 8 }}>
      <Row style={{ minHeight: 44 }}>
        <Muted>{time}</Muted>
        {e.state === "sending" ? <ActivityIndicator size="small" color={t.muted} />
          : e.state === "queued" ? <Pill text="Waiting to send" />
          : e.state === "failed" ? <Pill text="Not sent" color={t.critical} />
          : mood != null ? <Pill icon={moodIcon(mood)} text={moodLabel(mood)} /> : null}
        <View style={{ flex: 1 }} />
        {entry ? <IconButton icon="pencil-simple" label="Edit this entry" size={18} color={t.muted} onPress={() => router.push(`/entry/${entry.id}`)} /> : null}
        {entry || e.state === "failed" ? <IconButton icon="arrow-counter-clockwise" label="Undo this entry" size={18} color={t.muted} onPress={undo} /> : null}
      </Row>
      {e.kind === "mood" ? <Body>Logged a mood: {moodLabel(mood)}</Body> : null}
      {entry?.summary ? <H3>{entry.summary}</H3> : null}
      {words && !entry?.summary ? <Body numberOfLines={4}>{words}</Body> : null}
      {e.state === "queued" && e.kind === "voice" && !words ? <Muted>Voice note saved. It'll be written up when you're online.</Muted> : null}
      {v?.welcomeBack ? <Body color={t.muted}>Good to hear from you again.</Body> : null}
      {entry?.reply ? <MagnusSays text={entry.reply} />
        : e.state === "sending" && words ? <Muted>Magnus is reading it…</Muted>
        : entry?.status === "failed" && e.kind !== "mood" ? <Muted>Your words are saved. Magnus hasn't read them yet, and will try again within the hour.</Muted> : null}

      {entry?.structured?.counted?.length ? <CountedCard entryId={entry.id} counted={entry.structured.counted} /> : null}

      {entry && (entry.wins.length || entry.struggles.length) ? (
        <View style={{ gap: 4 }}>
          {entry.wins.map((w, i) => <Row key={`w${i}`} gap={8} style={{ alignItems: "flex-start" }}><Icon name="check" size={16} style={{ marginTop: 4 }} /><Body style={{ flex: 1 }}>{w}</Body></Row>)}
          {entry.struggles.map((s, i) => <Row key={`s${i}`} gap={8} style={{ alignItems: "flex-start" }}><Icon name="wind" size={16} color={t.muted} style={{ marginTop: 4 }} /><Body color={t.muted} style={{ flex: 1 }}>{s}</Body></Row>)}
        </View>
      ) : null}

      {v?.threads.length ? (
        <Row gap={6} style={{ flexWrap: "wrap" }}>
          {v.threads.map((th) => (
            <Chip key={th.id} label={`${th.isNew ? "New: " : ""}${th.title}`} icon={th.status === "solved" ? "check-circle" : "path"} onPress={() => router.push(`/thread/${th.id}`)} />
          ))}
        </Row>
      ) : null}

      {v?.recall ? (
        <View style={{ backgroundColor: t.sunk, borderRadius: 12, padding: 12, gap: 4 }}>
          <Label>This will pass</Label>
          <Body>{v.recall.text}</Body>
          {v.recall.quote ? <Muted>Then you wrote: “{v.recall.quote}”</Muted> : null}
          <Pressable onPress={() => router.push(`/thread/${v.recall!.threadId}`)}><Muted style={{ textDecorationLine: "underline" }}>See how it went</Muted></Pressable>
        </View>
      ) : null}

      {v?.solvedSuggestions.map((s) => (
        <Row key={s.id} gap={8} style={{ flexWrap: "wrap" }}>
          <Body style={{ flex: 1 }}>Mark “{s.title}” as solved?</Body>
          <Button small title="Solved" busy={busy === s.id} onPress={() => void solve(s.id)} />
        </Row>
      ))}

    </Pressable>
  );
}

/** Today's one reflection, when there is something worth saying. */
export function ReflectionCard({ r, onDone }: { r: Reflection; onDone: () => void }) {
  const t = useTheme();
  const label = r.kind === "solved_win" ? "A win" : r.kind === "weekly" ? "Your week" : r.kind === "goal_check" ? "Goal check" : "From your journal";
  const react = (x: "helpful" | "not_helpful" | null) => { onDone(); void journalApi.react(r.id, x).catch(() => {}); };
  return (
    <Card>
      <Row gap={10}><Icon name={r.kind === "solved_win" ? "confetti" : r.kind === "goal_check" ? "target" : "notebook"} size={20} /><Label color={t.ink}>{label}</Label></Row>
      <Body>{r.text}</Body>
      <Row gap={8} style={{ flexWrap: "wrap" }}>
        <Button small kind="secondary" title="Helpful" onPress={() => react("helpful")} />
        <Button small kind="ghost" title="Not now" onPress={() => react(null)} />
        {r.thread_id ? <Button small kind="ghost" title="Open" onPress={() => { router.push(`/thread/${r.thread_id}`); react(null); }} /> : null}
        {r.kind === "goal_check" ? <Button small kind="ghost" title="Talk it through" onPress={() => { router.push("/chat"); react(null); }} /> : null}
      </Row>
    </Card>
  );
}
