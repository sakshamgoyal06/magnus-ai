import React from "react";
import { View } from "react-native";
import { PILLAR_LABEL, type Pillar } from "../lib/theme";
import type { ProfileNote, ProfileTopic } from "../lib/types";
import { Field } from "./ui";

export type NoteDraft = { now_text: string; matters: string; know: string };
export const emptyNote = (): NoteDraft => ({ now_text: "", matters: "", know: "" });

/** Notes from the server as editable drafts, one per topic. */
export function draftsFrom(notes: ProfileNote[]): Record<ProfileTopic, NoteDraft> {
  const out = { about: emptyNote(), health: emptyNote(), wealth: emptyNote(), wisdom: emptyNote(), joy: emptyNote() } as Record<ProfileTopic, NoteDraft>;
  for (const n of notes) out[n.topic] = { now_text: n.now_text ?? "", matters: n.matters ?? "", know: n.know ?? "" };
  return out;
}

export function notesFrom(d: Record<ProfileTopic, NoteDraft>): Omit<ProfileNote, "updated_at">[] {
  return (Object.keys(d) as ProfileTopic[]).map((topic) => ({
    topic, now_text: d[topic].now_text.trim() || null, matters: d[topic].matters.trim() || null, know: d[topic].know.trim() || null,
  }));
}

/** The server keeps this much of each answer. */
const MAX_WORDS = 1500;

/** Placeholders per pillar, so the questions read naturally. */
const PROMPTS: Record<Pillar, { now: string; matters: string; know: string }> = {
  health: { now: "e.g. sleeping ~6h, gym twice a week, back pain on long days", matters: "e.g. energy for work and playing with the kids", know: "e.g. vegetarian, knee injury, the health app sends my score" },
  wealth: { now: "e.g. PM at a startup, saving 30%, thinking about switching", matters: "e.g. freedom to build my own thing", know: "e.g. salary on the 1st, EMI on the 5th, big decision this quarter" },
  wisdom: { now: "e.g. reading 2 books a month, learning Python", matters: "e.g. thinking clearly, writing better", know: "e.g. I learn best by building, audiobooks on drives" },
  joy: { now: "e.g. little time with friends, music every day", matters: "e.g. weekends with family, travel twice a year", know: "e.g. wife's birthday in March, I love old Bollywood" },
};

export function AboutFields({ value, onChange }: { value: NoteDraft; onChange: (v: NoteDraft) => void }) {
  return (
    <Field label="About you" value={value.know} onChangeText={(know) => onChange({ ...value, know })} multiline maxLength={MAX_WORDS}
      style={{ minHeight: 120, textAlignVertical: "top" }}
      placeholder="Work, city, who you live with, your routine, what a good week looks like, anything Magnus should always keep in mind."
      hint="In your own words. Hindi or Hinglish is fine." />
  );
}

export function PillarFields({ pillar, value, onChange }: { pillar: Pillar; value: NoteDraft; onChange: (v: NoteDraft) => void }) {
  const p = PROMPTS[pillar];
  const multi = { multiline: true, maxLength: MAX_WORDS, style: { minHeight: 64, textAlignVertical: "top" as const } };
  return (
    <View style={{ gap: 10 }}>
      <Field label={`Where you are with ${PILLAR_LABEL[pillar].toLowerCase()} right now`} value={value.now_text} placeholder={p.now} onChangeText={(now_text) => onChange({ ...value, now_text })} {...multi} />
      <Field label="What matters to you here, and why" value={value.matters} placeholder={p.matters} onChangeText={(matters) => onChange({ ...value, matters })} {...multi} />
      <Field label="Anything else Magnus should know" value={value.know} placeholder={p.know} onChangeText={(know) => onChange({ ...value, know })} {...multi} />
    </View>
  );
}
