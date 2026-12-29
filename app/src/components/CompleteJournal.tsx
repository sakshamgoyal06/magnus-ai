import * as Haptics from "expo-haptics";
import React, { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { useTopic } from "../lib/bus";
import { closeDraft, hasMoment, keepMoment, NO_MOMENT, saveDraft, unsent, type CloseDraft } from "../lib/day";
import { useDictation } from "../lib/dictation";
import { ENERGY_LABELS, moodIcon, moodLabel, MOOD_LABELS } from "../lib/journal";
import { momentsOn, photosOnly } from "../lib/moments";
import { font, PILLAR_LABEL, PILLARS, useTheme } from "../lib/theme";
import { openPictures } from "./BoardBits";
import { Icon } from "./Icon";
import { MAX_PHOTOS, PhotoStrip } from "./ItemPhotos";
import { Body, Button, Chip, Divider, H3, IconButton, Label, Muted, Panel, Row } from "./ui";

const LEVELS = [-2, -1, 0, 1, 2];
type Input = React.ComponentRef<typeof TextInput>;
type Part = "day" | "moment" | "mind";
/** Which words of the draft each part writes. */
const WORDS = { day: "text", moment: "caption", mind: "dump" } as const;

export interface JournalHandle { startVoice(): void; focusText(): void }

/** The day's draft. Every change is on the phone before it's on the screen, so saving right after never brings old words back. */
export function useJournalDraft(day: () => string) {
  const [draft, setDraft] = useState<CloseDraft>(() => closeDraft(day()));
  const latest = useRef(draft);
  const show = (d: CloseDraft) => { latest.current = d; setDraft(d); };
  return {
    draft,
    change: (p: Partial<CloseDraft>) => { const d = { ...latest.current, ...p }; saveDraft(d); show(d); },
    /** Read it from the phone again: saved, or changed by the other screen. */
    reload: () => show(closeDraft(day())),
  };
}

/**
 * The whole journal in one panel: how the day was, moments with photos, and whatever is on your mind. The same on the
 * Journal tab and in Close the day, writing into one draft on the phone, so what's half written in one is there in the
 * other. Every part is optional and can be typed or said. `foot` draws the buttons: `settle` stops the microphone and
 * gives back everything written.
 */
export const CompleteJournal = forwardRef<JournalHandle, {
  draft: CloseDraft; change: (p: Partial<CloseDraft>) => void; ask?: string | null;
  /** Closing the day also asks for energy. */
  energy?: boolean;
  /** Lines already in today's journal, so nothing is told twice. */
  said?: { id: string; summary: string | null; mood: number | null }[];
  foot: (s: { empty: boolean; settle: () => Promise<CloseDraft> }) => React.ReactNode;
}>(function CompleteJournal({ draft: d, change, ask, energy, said = [], foot }, ref) {
  const t = useTheme();
  useTopic("items");
  const dict = useDictation();
  // One microphone, so one part listens at a time.
  const [into, setInto] = useState<Part>("day");
  const input = useRef<Input>(null);
  // Stopping the microphone takes a moment, and typing can go on meanwhile: always add to the newest words.
  const now = useRef(d);
  now.current = d;
  const kept = momentsOn(d.day).filter((m) => !photosOnly(m)).length;

  async function settle(): Promise<CloseDraft> {
    const heard = dict.listening ? await dict.stop() : "";
    if (!heard) return now.current;
    const p: Partial<CloseDraft> = { [WORDS[into]]: joined(now.current[WORDS[into]], heard) };
    if (into === "day") p.spoken = true;
    if (into === "mind") p.dumpSpoken = true;
    change(p);
    return { ...now.current, ...p };
  }
  async function mic(part: Part) {
    if (dict.listening) { await settle(); if (into === part) return; }
    setInto(part);
    if (await dict.start()) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  }
  async function addPhotos(to: "dayPhotos" | "photos", from: "camera" | "gallery") {
    const before = await settle();
    const uris = await openPictures(from, MAX_PHOTOS - before[to].length);
    if (uris.length) change({ [to]: [...now.current[to], ...uris].slice(0, MAX_PHOTOS) });
  }
  const photosOf = (to: "dayPhotos" | "photos") => ({
    photos: d[to], onPhoto: (from: "camera" | "gallery") => void addPhotos(to, from), onRemove: (u: string) => change({ [to]: d[to].filter((x) => x !== u) }),
  });
  async function keepOne() {
    const all = await settle();
    if (!hasMoment(all)) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    change(NO_MOMENT);
    void keepMoment(all);
  }

  useImperativeHandle(ref, () => ({ startVoice: () => { if (!dict.listening) void mic("day"); }, focusText: () => input.current?.focus() }));

  const live = (p: Part) => (dict.listening && into === p ? dict.live : null);
  const moment = hasMoment(d) || live("moment") != null;
  const saidLines = said.filter((e) => e.summary);

  return (
    <Panel tone="mind" icon="notebook" title="Today's journal" line="Write any part of it, and leave the rest.">
      <Row gap={6}>
        {LEVELS.map((m) => {
          const on = d.mood === m;
          return (
            <Pressable key={m} onPress={() => { void Haptics.selectionAsync(); change({ mood: on ? null : m }); }} accessibilityRole="button" accessibilityLabel={`Mood ${moodLabel(m)}`} accessibilityState={{ selected: on }}
              style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 4, paddingVertical: 10, borderRadius: 14, backgroundColor: on ? t.action : t.wash, opacity: pressed ? 0.7 : 1 })}>
              <Icon name={moodIcon(m)} size={26} color={on ? t.actionInk : t.ink} />
              <Text style={{ fontFamily: font.bodyMedium, fontSize: 13, color: on ? t.actionInk : t.muted }}>{MOOD_LABELS[m + 2]}</Text>
            </Pressable>
          );
        })}
      </Row>
      {energy ? (
        <View style={{ gap: 6 }}>
          <Label>Energy</Label>
          <Row gap={6}>
            {LEVELS.map((e) => {
              const on = d.energy === e;
              return (
                <Pressable key={e} onPress={() => { void Haptics.selectionAsync(); change({ energy: on ? null : e }); }} accessibilityRole="button" accessibilityLabel={`Energy ${ENERGY_LABELS[e + 2]}`} accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({ flex: 1, alignItems: "center", justifyContent: "center", minHeight: 44, borderRadius: 14, backgroundColor: on ? t.action : t.wash, opacity: pressed ? 0.7 : 1 })}>
                  <Text numberOfLines={1} style={{ fontFamily: font.bodyMedium, fontSize: 14, color: on ? t.actionInk : t.ink }}>{ENERGY_LABELS[e + 2]}</Text>
                </Pressable>
              );
            })}
          </Row>
        </View>
      ) : null}

      <Words ref={input} title="Tell about your day" line={ask ?? "Magnus reads it and answers."} hint="Aaj kaisa raha…" tall value={d.text} live={live("day")} {...photosOf("dayPhotos")}
        onChange={(text) => change({ text })} onMic={() => void mic("day")} />
      {saidLines.length ? (
        <View style={{ gap: 4 }}>
          <Label>Already written today</Label>
          {saidLines.map((e) => <Row key={e.id} gap={10} style={{ alignItems: "flex-start" }}><Icon name={e.mood != null ? moodIcon(e.mood) : "notebook"} size={16} color={t.muted} style={{ marginTop: 4 }} /><Body style={{ flex: 1 }} numberOfLines={2}>{e.summary}</Body></Row>)}
        </View>
      ) : null}

      <Divider tone="mind" />
      <Words title="Add a moment" line={kept ? `${kept} kept today. Words, photos or both.` : "One small thing worth keeping, in words, photos or both."} hint="Chai on the roof with Papa" value={d.caption} live={live("moment")} {...photosOf("photos")}
        onChange={(caption) => change({ caption })} onMic={() => void mic("moment")} />
      {moment ? (
        <>
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            {PILLARS.map((p) => <Chip key={p} label={PILLAR_LABEL[p]} icon={p} pillar={p} selected={d.pillar === p} onPress={() => change({ pillar: d.pillar === p ? null : p })} />)}
          </Row>
          <Button small kind="secondary" icon="plus" title="Keep it and add another" onPress={() => void keepOne()} style={{ alignSelf: "flex-start" }} />
        </>
      ) : null}

      <Divider tone="mind" />
      <Words title="Empty your mind" line="To-dos, worries, ideas. Magnus files each one, so you don't have to hold them." hint="Call the bank, that trip idea…" value={d.dump} live={live("mind")}
        onChange={(dump) => change({ dump })} onMic={() => void mic("mind")} />

      {foot({ empty: !unsent(d) && d.mood == null && !dict.listening, settle })}
    </Panel>
  );
});

const joined = (before: string, heard: string) => [before.trim(), heard].filter(Boolean).join("\n");

/** One part: its name, a microphone, and a box that grows as you write. `live` is what's being heard, or null when it isn't listening. */
const Words = forwardRef<Input, {
  title: string; line: string; hint: string; tall?: boolean; value: string; live: string | null; onChange: (text: string) => void; onMic: () => void;
  /** Parts that take photos have Camera and Gallery beside the microphone. */
  photos?: string[]; onPhoto?: (from: "camera" | "gallery") => void; onRemove?: (uri: string) => void;
}>(function Words({ title, line, hint, tall, value, live, onChange, onMic, photos = [], onPhoto, onRemove }, ref) {
  const t = useTheme();
  const listening = live != null;
  const box = { minHeight: tall ? 96 : 50, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: t.bg, borderWidth: 1, borderColor: listening ? t.critical : t.tone.mind.edge };
  return (
    <View style={{ gap: 8 }}>
      <Row gap={12}>
        <H3 accessibilityRole="header" style={{ flex: 1 }}>{title}</H3>
        <Row gap={6}>
        {onPhoto && photos.length < MAX_PHOTOS ? (
          <>
            <IconButton icon="camera" label={`Take a photo, ${title}`} onPress={() => onPhoto("camera")} style={{ backgroundColor: t.wash }} />
            <IconButton icon="images" label={`Add from gallery, ${title}`} onPress={() => onPhoto("gallery")} style={{ backgroundColor: t.wash }} />
          </>
        ) : null}
        <Pressable onPress={onMic} accessibilityRole="button" accessibilityLabel={listening ? `Stop, ${title}` : `Say it, ${title}`}
          style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: listening ? t.critical : t.wash, opacity: pressed ? 0.7 : 1 })}>
          <Icon name={listening ? "stop" : "microphone"} size={22} color={listening ? t.onCritical : t.ink} />
        </Pressable>
        </Row>
      </Row>
      <Muted>{line}</Muted>
      {listening ? (
        <View style={box}><Body color={live ? t.ink : t.muted}>{live ? joined(value, live) : [value.trim(), "Take your time. Pauses are fine."].filter(Boolean).join("\n")}</Body></View>
      ) : (
        <TextInput ref={ref} value={value} onChangeText={onChange} multiline placeholder={hint} placeholderTextColor={t.muted} accessibilityLabel={title}
          style={[box, { maxHeight: 260, textAlignVertical: "top", color: t.ink, fontFamily: font.body, fontSize: 16, lineHeight: 23 }]} />
      )}
      {photos.length ? <PhotoStrip item={{ id: "new", photos, photo_links: Object.fromEntries(photos.map((u) => [u, u])) }} onRemove={onRemove} /> : null}
    </View>
  );
});
