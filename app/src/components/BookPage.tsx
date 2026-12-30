import { Image } from "expo-image";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";
import { moodIcon } from "../lib/journal";
import { font, PILLAR_LABEL, useTheme, type Pillar } from "../lib/theme";
import { movedPage, spanLabel, weekdayInitial, weekdayName, type Book, type BookLine, type BookPhoto, type Moved, type MovedThing, type Shelf } from "../lib/weekBook";
import { PhotoViewer } from "./ChatParts";
import { Icon } from "./Icon";
import { MagnusSays } from "./Journal";
import { Body, Button, Chip, Divider, Empty, Few, Label, Muted, Panel, PillarMark, Row, Sheet } from "./ui";

/** Each day as weather, a small dot where nothing was written. */
export function DayWeather({ days }: { days: Book["days"] }) {
  const t = useTheme();
  return (
    <Row gap={0}>
      {days.map((d) => (
        <View key={d.day} style={{ flex: 1, alignItems: "center", gap: 4 }}>
          <View style={{ height: 24, alignItems: "center", justifyContent: "center" }}>
            {d.mood != null ? <Icon name={moodIcon(d.mood)} size={20} /> : d.wrote ? <Icon name="flower" size={16} color={t.tone.mind.fg} /> : <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: t.line }} />}
          </View>
          <Text style={{ fontFamily: font.bodyMedium, fontSize: 12, color: t.muted }}>{weekdayInitial(d.day)}</Text>
        </View>
      ))}
    </Row>
  );
}

/** Your own words, at reading size. Tap for the whole entry or moment. */
function Quote({ l }: { l: BookLine }) {
  const open = () => router.push(l.entryId ? `/entry/${l.entryId}` : `/item/${l.itemId}`);
  return (
    <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={`${weekdayName(l.day)}: ${l.text}`} style={({ pressed }) => ({ paddingVertical: 8, gap: 2, opacity: pressed ? 0.6 : 1 })}>
      <Body>“{l.text}”</Body>
      <Muted>{weekdayName(l.day)}, {spanLabel(l.day, l.day)}</Muted>
    </Pressable>
  );
}

/** Photos, the first one large. */
function Photos({ photos }: { photos: BookPhoto[] }) {
  const t = useTheme();
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const gap = 6, full = width - 32, third = Math.floor((full - gap * 2) / 3);
  const shown = all ? photos : photos.slice(0, 7);
  const tile = (p: BookPhoto, i: number, w: number, h: number) => (
    <Pressable key={p.path} onPress={() => setOpen(i)} accessibilityRole="imagebutton" accessibilityLabel={`${p.title ?? "Photo"}, ${weekdayName(p.day)}. Tap to open`}>
      <Image source={{ uri: p.link, cacheKey: p.path }} style={{ width: w, height: h, borderRadius: 16, backgroundColor: t.sunk }} contentFit="cover" />
    </Pressable>
  );
  return (
    <View style={{ gap }}>
      {tile(shown[0]!, 0, full, Math.round(full * 0.68))}
      {shown.length > 1 ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap }}>{shown.slice(1).map((p, i) => tile(p, i + 1, third, third))}</View> : null}
      {photos.length > shown.length ? <Pressable onPress={() => setAll(true)} accessibilityRole="button" style={{ minHeight: 44, justifyContent: "center" }}><Body style={{ textAlign: "center", fontFamily: font.bodySemi }}>All {photos.length} photos</Body></Pressable> : null}
      {open != null ? <PhotoViewer uris={photos.map((p) => p.link)} cacheKeys={photos.map((p) => p.path)} start={open} onClose={() => setOpen(null)} /> : null}
    </View>
  );
}

/** A week or a trip: photos, your lines, what Magnus made of it, who was there and what moved. */
export function BookPage({ b }: { b: Book }) {
  const t = useTheme();
  if (!b.lines.length && !b.photos.length && !b.moved.length && !b.days.some((d) => d.wrote)) {
    return <Empty icon="notebook" title="Nothing written in these days" line="Entries, moments and photos from these days show up here." />;
  }
  return (
    <>
      {b.photos.length ? <Photos photos={b.photos} /> : null}
      {b.days.length <= 14 ? <DayWeather days={b.days} /> : null}
      {b.note ? <MagnusSays text={b.note} /> : null}
      {b.lines.length ? (
        <Panel tone="mind" icon="notebook" title="In your words">
          <Few items={b.lines} max={7}>{(l, i) => <React.Fragment key={`${l.entryId ?? l.itemId}${l.text}`}>{i ? <Divider tone="mind" /> : null}<Quote l={l} /></React.Fragment>}</Few>
        </Panel>
      ) : null}
      {b.people.length ? (
        <Panel icon="users" title="Who was there">
          <Row gap={6} style={{ flexWrap: "wrap" }}>
            {b.people.map((p) => <Chip key={p.personId ?? p.name} label={p.days > 1 ? `${p.name}, ${p.days} days` : p.name} onPress={p.personId ? () => router.push(`/person/${p.personId}`) : undefined} />)}
          </Row>
        </Panel>
      ) : null}
      {b.moved.length ? <WhatMoved moved={b.moved} /> : null}
    </>
  );
}

/** Things done, steps and pages, by pillar. Each opens its goal, to-do or book; a routine shows which days it was done. */
function WhatMoved({ moved }: { moved: Moved[] }) {
  const t = useTheme();
  const [routine, setRoutine] = useState<MovedThing | null>(null);
  const [all, setAll] = useState<(Pillar | null)[]>([]);
  return (
    <Panel icon="path" title="What moved">
      {moved.map((m, i) => {
        const open = all.includes(m.pillar);
        return (
          <View key={m.pillar ?? "none"}>
            {i ? <View style={{ paddingBottom: 10 }}><Divider /></View> : null}
            <Row gap={8} style={{ minHeight: 28 }}>{m.pillar ? <PillarMark pillar={m.pillar} size={20} /> : null}<Label color={t.ink}>{m.pillar ? PILLAR_LABEL[m.pillar] : "Everything else"}</Label></Row>
            {[...m.things, ...(open ? m.rest ?? [] : [])].map((x, j) => {
              const page = movedPage(x), tap = page ? () => router.push(page) : x.days ? () => setRoutine(x) : null;
              return (
                <Pressable key={`${x.itemId}${j}`} onPress={tap ?? undefined} disabled={!tap} accessibilityRole={tap ? "button" : undefined} accessibilityLabel={x.line ? `${x.title}, ${x.line}` : x.title}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingVertical: 6, opacity: pressed ? 0.6 : 1 })}>
                  <Body style={{ flex: 1 }} numberOfLines={2}>{x.title}</Body>
                  {x.line ? <Muted>{x.line}</Muted> : null}
                  {tap ? <Icon name="caret-right" size={14} color={t.muted} /> : null}
                </Pressable>
              );
            })}
            {m.rest?.length ? (
              <Pressable onPress={() => setAll(open ? all.filter((p) => p !== m.pillar) : [...all, m.pillar])} accessibilityRole="button" accessibilityState={{ expanded: open }}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, opacity: pressed ? 0.6 : 1 })}>
                <Label color={t.ink}>{open ? "Show less" : `Show ${m.rest.length} more`}</Label><Icon name={open ? "caret-up" : "caret-down"} size={14} color={t.muted} />
              </Pressable>
            ) : m.more ? <Muted>and {m.more} more</Muted> : null}
          </View>
        );
      })}
      <Sheet visible={!!routine} onClose={() => setRoutine(null)} title={routine?.title}>
        <Muted>Done on {routine?.days?.length === 1 ? "1 day" : `${routine?.days?.length ?? 0} days`}</Muted>
        {routine?.days?.map((d) => <Row key={d} gap={10} style={{ minHeight: 32 }}><Icon name="check" size={16} color={t.muted} /><Body>{weekdayName(d)}, {spanLabel(d, d)}</Body></Row>)}
        <Button small kind="secondary" title="See your routines" onPress={() => { setRoutine(null); router.push("/routines"); }} style={{ alignSelf: "flex-start" }} />
      </Sheet>
    </Panel>
  );
}

/** The last week, as one quiet row in the Journal. The page behind it has the words and photos. */
export function YourWeek({ s, title }: { s: NonNullable<Shelf["latest"]>; title: string }) {
  return <Panel icon="calendar-dots" title={title} line={spanLabel(s.from, s.to)} onPress={() => router.push(`/week-of/${s.to}`)} />;
}
