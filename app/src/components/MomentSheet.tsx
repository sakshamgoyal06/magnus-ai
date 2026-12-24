import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, View } from "react-native";
import { useDictation } from "../lib/dictation";
import { hhmm } from "../lib/logic";
import { addMoment } from "../lib/moments";
import { PILLAR_LABEL, PILLARS, useTheme, type Pillar } from "../lib/theme";
import type { Item } from "../lib/types";
import { openPictures } from "./BoardBits";
import { Icon } from "./Icon";
import { MAX_PHOTOS, PhotoStrip } from "./ItemPhotos";
import { Body, Button, Card, Chip, Field, Label, Muted, PillarMark, Row, Sheet } from "./ui";

/**
 * Keep one small thing from the day: a line, typed or said, a photo or both, and what part of life it belongs to
 * if you like. Saved as it is, with no answer from Magnus. What's half written stays if you close the sheet.
 */
export function MomentSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const [text, setText] = useState("");
  const [pillar, setPillar] = useState<Pillar | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const dict = useDictation({ quiet: true });
  const joined = (heard: string) => [text.trim(), heard].filter(Boolean).join(" ");

  async function mic() {
    if (!dict.listening) { if (await dict.start()) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); return; }
    setText(joined(await dict.stop()));
  }
  async function add(from: "camera" | "gallery") {
    if (dict.listening) setText(joined(await dict.stop()));
    const uris = await openPictures(from, MAX_PHOTOS - photos.length);
    if (uris.length) setPhotos((p) => [...p, ...uris].slice(0, MAX_PHOTOS));
  }
  async function close() {
    if (dict.listening) setText(joined(await dict.stop()));
    onClose();
  }
  async function save() {
    const words = dict.listening ? joined(await dict.stop()) : text;
    if (!words.trim() && !photos.length) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    void addMoment({ text: words, pillar, photos });
    setPhotos([]);
    setText("");
    setPillar(null);
    onClose();
  }

  return (
    <Sheet visible={visible} onClose={() => void close()} title="Add a moment">
      <Muted>One small thing worth keeping, in words, a photo or both.</Muted>
      <Field value={dict.listening ? joined(dict.live) : text} onChangeText={setText} editable={!dict.listening} multiline autoFocus accessibilityLabel="Moment"
        placeholder={dict.listening ? "Listening…" : "Chai on the roof with Papa"} style={{ minHeight: 88, textAlignVertical: "top" }} />
      {dict.error ? <Muted>{dict.error.message}</Muted> : null}
      <PhotoStrip item={{ id: "new", photos, photo_links: Object.fromEntries(photos.map((u) => [u, u])) }} onRemove={(u) => setPhotos((p) => p.filter((x) => x !== u))}>
        {photos.length < MAX_PHOTOS ? (
          <>
            <PhotoTile icon="camera" label="Camera" onPress={() => void add("camera")} />
            <PhotoTile icon="images" label="Gallery" onPress={() => void add("gallery")} />
          </>
        ) : null}
      </PhotoStrip>
      <Label>Part of (if you like)</Label>
      <Row gap={8} style={{ flexWrap: "wrap" }}>
        {PILLARS.map((p) => <Chip key={p} label={PILLAR_LABEL[p]} icon={p} pillar={p} selected={pillar === p} onPress={() => setPillar(pillar === p ? null : p)} />)}
      </Row>
      <Row gap={8} style={{ marginTop: 4 }}>
        <Button kind={dict.listening ? "danger" : "secondary"} icon={dict.listening ? "stop" : "microphone"} title={dict.listening ? "Stop" : "Say it"} onPress={() => void mic()} />
        <Button title="Keep it" disabled={!text.trim() && !dict.listening && !photos.length} onPress={() => void save()} style={{ flex: 1 }} />
      </Row>
    </Sheet>
  );
}

function PhotoTile({ icon, label, onPress }: { icon: "camera" | "images"; label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={icon === "camera" ? "Take a photo" : "Add from gallery"}
      style={({ pressed }) => ({ width: 72, height: 72, borderRadius: 12, borderWidth: 1.5, borderStyle: "dashed", borderColor: t.line, alignItems: "center", justifyContent: "center", gap: 2, opacity: pressed ? 0.6 : 1 })}>
      <Icon name={icon} size={22} color={t.ink} />
      <Muted style={{ fontSize: 12 }}>{label}</Muted>
    </Pressable>
  );
}

/** A day's moments, one line each, with their photos. Tap one to edit or delete it. */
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
          {m.photos?.length ? <View style={{ marginTop: 8, marginLeft: 32 }}><PhotoStrip item={m} /></View> : null}
        </Pressable>
      ))}
    </Card>
  );
}
