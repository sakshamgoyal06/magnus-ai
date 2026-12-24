import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { useDictation } from "../lib/dictation";
import { hhmm } from "../lib/logic";
import { addMoment } from "../lib/moments";
import { PILLAR_LABEL, PILLARS, type Pillar } from "../lib/theme";
import type { Item } from "../lib/types";
import { Icon } from "./Icon";
import { Body, Button, Card, Chip, Field, Label, Muted, PillarMark, Row, Sheet } from "./ui";

/**
 * Keep one small thing from the day: a line, typed or said, and what part of life it belongs to if you
 * like. Saved as it is, with no answer from Magnus. What's half written stays if you close the sheet.
 */
export function MomentSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const [text, setText] = useState("");
  const [pillar, setPillar] = useState<Pillar | null>(null);
  const dict = useDictation({ quiet: true });
  const joined = (heard: string) => [text.trim(), heard].filter(Boolean).join(" ");

  async function mic() {
    if (!dict.listening) { if (await dict.start()) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); return; }
    setText(joined(await dict.stop()));
  }
  async function close() {
    if (dict.listening) setText(joined(await dict.stop()));
    onClose();
  }
  async function save() {
    const words = dict.listening ? joined(await dict.stop()) : text;
    if (!words.trim()) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    void addMoment({ text: words, pillar });
    setText("");
    setPillar(null);
    onClose();
  }

  return (
    <Sheet visible={visible} onClose={() => void close()} title="Add a moment">
      <Muted>One small thing worth keeping. It's saved just as you say it.</Muted>
      <Field value={dict.listening ? joined(dict.live) : text} onChangeText={setText} editable={!dict.listening} multiline autoFocus accessibilityLabel="Moment"
        placeholder={dict.listening ? "Listening…" : "Chai on the roof with Papa"} style={{ minHeight: 88, textAlignVertical: "top" }} />
      {dict.error ? <Muted>{dict.error.message}</Muted> : null}
      <Label>Part of (if you like)</Label>
      <Row gap={8} style={{ flexWrap: "wrap" }}>
        {PILLARS.map((p) => <Chip key={p} label={PILLAR_LABEL[p]} icon={p} pillar={p} selected={pillar === p} onPress={() => setPillar(pillar === p ? null : p)} />)}
      </Row>
      <Row gap={8} style={{ marginTop: 4 }}>
        <Button kind={dict.listening ? "danger" : "secondary"} icon={dict.listening ? "stop" : "microphone"} title={dict.listening ? "Stop" : "Say it"} onPress={() => void mic()} />
        <Button title="Keep it" disabled={!text.trim() && !dict.listening} onPress={() => void save()} style={{ flex: 1 }} />
      </Row>
    </Sheet>
  );
}

/** A day's moments, one line each. Tap one to edit or delete it. */
export function MomentsOfDay({ items }: { items: Item[] }) {
  return (
    <Card style={{ gap: 2, paddingVertical: 10 }}>
      {items.map((m) => (
        <Pressable key={m.id} onPress={() => router.push(`/item/${m.id}`)} accessibilityRole="button" accessibilityLabel={`Moment: ${m.title}`}
          style={({ pressed }) => ({ paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
          <Row gap={12} style={{ alignItems: "flex-start" }}>
            <View style={{ marginTop: 2 }}>{m.pillar ? <PillarMark pillar={m.pillar} size={20} /> : <Icon name="flower" size={20} />}</View>
            <Body style={{ flex: 1 }} numberOfLines={3}>{m.title}</Body>
            <Muted style={{ marginTop: 2 }}>{hhmm(new Date(m.created_at))}</Muted>
          </Row>
        </Pressable>
      ))}
    </Card>
  );
}
