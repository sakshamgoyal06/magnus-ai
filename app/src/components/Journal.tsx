import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { forwardRef, useImperativeHandle, useState } from "react";
import { ActivityIndicator, Alert, Pressable, Text, TextInput, View } from "react-native";
import { Icon, MagnusMark } from "./Icon";
import { emit } from "../lib/bus";
import { useDictation } from "../lib/dictation";
import { useNow } from "../lib/hooks";
import {
  journal, journalApi, moodIcon, moodLabel, undoJournal, type LocalEntry, type Reflection,
} from "../lib/journal";
import { mmss } from "../lib/logic";
import type { MoodDay } from "../lib/evening";
import { font, useTheme } from "../lib/theme";
import { Body, Button, Card, Chip, H3, Label, Muted, Pill, Row } from "./ui";

export interface ComposerHandle { startVoice(): void; focusText(): void }

/**
 * Talk or type. One tap starts recording and one tap stops and sends, so a long vent needs no
 * holding. A row of mood dots logs just a feeling, no words needed.
 */
export const JournalComposer = forwardRef<ComposerHandle, { onSent?: () => void }>(function JournalComposer({ onSent }, ref) {
  const t = useTheme();
  const [text, setText] = useState("");
  const dict = useDictation();
  const now = useNow(500);
  const recording = dict.listening;
  const seconds = dict.startedAt ? Math.max(0, (now.getTime() - dict.startedAt) / 1000) : 0;
  const input = React.useRef<React.ComponentRef<typeof TextInput>>(null);

  async function start() {
    if (await dict.start()) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  }

  // The phone's Google speech recognition types it out live; the words are saved as the entry.
  async function stop(send: boolean) {
    if (!send) { dict.cancel(); return; }
    const words = await dict.stop();
    if (!words) { void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning); return; }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await journal({ kind: "voice", text: [text.trim(), words].filter(Boolean).join("\n") });
    setText("");
    onSent?.();
  }

  async function sendText() {
    const words = text.trim();
    if (!words) return;
    setText("");
    await journal({ kind: "text", text: words });
    onSent?.();
  }

  async function mood(m: number) {
    void Haptics.selectionAsync();
    await journal({ kind: "mood", mood: m });
    onSent?.();
  }

  useImperativeHandle(ref, () => ({ startVoice: () => void start(), focusText: () => input.current?.focus() }));

  if (recording) {
    return (
      <Card style={{ alignItems: "center", gap: 14, paddingVertical: 24 }}>
        <Row><View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: t.critical }} /><Text style={{ fontFamily: font.mono, fontSize: 18, color: t.ink }}>{mmss(seconds)}</Text></Row>
        {dict.live ? <Body style={{ textAlign: "center" }}>{dict.live}</Body> : <Muted>Take your time. Pauses are fine.</Muted>}
        <Pressable onPress={() => void stop(true)} accessibilityLabel="Stop and save"
          style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: t.critical, alignItems: "center", justifyContent: "center" }}>
          <Icon name="stop" size={32} color={t.onCritical} />
        </Pressable>
        <Pressable onPress={() => void stop(false)} hitSlop={10}><Muted style={{ textDecorationLine: "underline" }}>Discard</Muted></Pressable>
      </Card>
    );
  }

  return (
    <Card style={{ gap: 12 }}>
      <Row gap={12}>
        <Pressable onPress={() => void start()} accessibilityLabel="Record a journal voice note"
          style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: t.action, alignItems: "center", justifyContent: "center" }}>
          <Icon name="microphone" size={30} color={t.actionInk} />
        </Pressable>
        <View style={{ flex: 1, gap: 2 }}>
          <H3>How's it going?</H3>
          <Muted>Tap to talk, or write below. Magnus reads it and answers.</Muted>
        </View>
      </Row>
      <Row gap={8} style={{ alignItems: "flex-end" }}>
        <TextInput
          ref={input} value={text} onChangeText={setText} multiline placeholder="Aaj kaisa raha…" placeholderTextColor={t.muted}
          style={{ flex: 1, minHeight: 44, maxHeight: 160, paddingHorizontal: 14, paddingTop: 11, paddingBottom: 11, borderRadius: 14,
            backgroundColor: t.bg, borderWidth: 1, borderColor: t.line, color: t.ink, fontFamily: font.body, fontSize: 16 }}
          accessibilityLabel="Journal entry"
        />
        {text.trim() ? (
          <Pressable onPress={() => void sendText()} accessibilityLabel="Save entry"
            style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: t.action }}>
            <Icon name="arrow-up" size={20} color={t.actionInk} />
          </Pressable>
        ) : null}
      </Row>
      <Row gap={6}>
        {[-2, -1, 0, 1, 2].map((m) => (
          <Pressable key={m} onPress={() => void mood(m)} accessibilityRole="button" accessibilityLabel={`Mood ${moodLabel(m)}`}
            style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 4, paddingVertical: 10, borderRadius: 14, backgroundColor: pressed ? t.raised : t.sunk })}>
            <Icon name={moodIcon(m)} size={26} />
            <Text style={{ fontFamily: font.bodyMedium, fontSize: 13, color: t.muted }}>{moodLabel(m)}</Text>
          </Pressable>
        ))}
      </Row>
    </Card>
  );
});

/** The last 14 days as weather, one per day. Empty days are just a small dot: no guilt. */
export function MoodStrip({ days }: { days: MoodDay[] }) {
  const t = useTheme();
  const byDay = new Map(days.map((d) => [d.day, d]));
  const cells = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (13 - i));
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return { key, day: d, row: byDay.get(key) };
  });
  return (
    <View style={{ gap: 6 }}>
      <Row gap={0}>
        {cells.map((c) => (
          <View key={c.key} style={{ flex: 1, alignItems: "center", gap: 4 }}>
            <View style={{ width: 18, height: 20, alignItems: "center", justifyContent: "center" }}>
              {c.row?.mood != null ? <Icon name={moodIcon(c.row.mood)} size={18} /> : <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: t.line }} />}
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
    <View style={{ flexDirection: "row", gap: 10, backgroundColor: t.sunk, borderRadius: 14, padding: 12 }}>
      <View style={{ marginTop: 3 }}><MagnusMark size={18} /></View>
      <Body style={{ flex: 1 }}>{text}</Body>
    </View>
  );
}

/** One entry with what Magnus understood. Edit opens the entry; Undo removes it. `inDay`: the day is already in the heading. */
export function EntryCard({ e, full, inDay }: { e: LocalEntry; full?: boolean; inDay?: boolean }) {
  const t = useTheme();
  const [busy, setBusy] = useState<string | null>(null);
  const v = e.view;
  const entry = v?.entry;
  const words = e.words ?? entry?.original_text ?? entry?.transcript;
  const when = new Date(e.createdAt);
  const time = when.toLocaleString(undefined, { ...(inDay ? {} : { weekday: "short", day: "numeric", month: "short" }), hour: "2-digit", minute: "2-digit" });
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
    <Card onPress={entry ? () => router.push(`/entry/${entry.id}`) : undefined}>
      <Row style={{ justifyContent: "space-between" }}>
        <Muted>{time}</Muted>
        {e.state === "sending" ? <ActivityIndicator size="small" color={t.muted} />
          : e.state === "queued" ? <Pill text="Waiting to send" />
          : e.state === "failed" ? <Pill text="Not sent" color={t.critical} />
          : <Pill icon={mood == null ? undefined : moodIcon(mood)} text={moodLabel(mood)} />}
      </Row>
      {e.kind === "mood" ? <Body>Logged a mood: {moodLabel(mood)}</Body> : null}
      {entry?.summary ? <H3>{entry.summary}</H3> : null}
      {words && (full || !entry?.summary) ? <Body numberOfLines={full ? undefined : 4}>{words}</Body> : null}
      {e.state === "queued" && e.kind === "voice" && !words ? <Muted>Voice note saved. It'll be written up when you're online.</Muted> : null}
      {v?.welcomeBack ? <Body color={t.muted}>Good to hear from you again.</Body> : null}
      {entry?.reply ? <MagnusSays text={entry.reply} />
        : e.state === "sending" && words ? <Muted>Magnus is reading it…</Muted>
        : entry?.status === "failed" && e.kind !== "mood" ? <Muted>Your words are saved. Magnus hasn't read them yet, and will try again within the hour.</Muted> : null}

      {entry && (entry.wins.length || entry.struggles.length) ? (
        <View style={{ gap: 4 }}>
          {entry.wins.map((w, i) => <Row key={`w${i}`} gap={8} style={{ alignItems: "flex-start" }}><Icon name="check" size={16} style={{ marginTop: 4 }} /><Body style={{ flex: 1 }}>{w}</Body></Row>)}
          {entry.struggles.map((s, i) => <Row key={`s${i}`} gap={8} style={{ alignItems: "flex-start" }}><Icon name="wind" size={16} color={t.muted} style={{ marginTop: 4 }} /><Body color={t.muted} style={{ flex: 1 }}>{s}</Body></Row>)}
        </View>
      ) : null}
      {entry?.themes.length ? <Row gap={6} style={{ flexWrap: "wrap" }}>{entry.themes.map((th) => <Pill key={th} text={th} />)}</Row> : null}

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

      {entry || e.state === "failed" ? (
        <Row gap={8}>
          {entry ? <Button small kind="secondary" title="Edit" onPress={() => router.push(`/entry/${entry.id}`)} /> : null}
          <Button small kind="ghost" title="Undo" onPress={undo} />
        </Row>
      ) : null}
    </Card>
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
