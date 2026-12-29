import { Image } from "expo-image";
import { router } from "expo-router";
import React, { useState } from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";
import { moodIcon } from "../lib/journal";
import { font, useTheme } from "../lib/theme";
import { spanLabel, weekdayInitial, weekdayName, type Book, type BookLine, type BookPhoto, type Shelf } from "../lib/weekBook";
import { PhotoViewer } from "./ChatParts";
import { Icon } from "./Icon";
import { MagnusSays } from "./Journal";
import { Body, Chip, Divider, Empty, Few, Label, Muted, Panel, PillarMark, Row } from "./ui";

const PILLAR_NAME = { health: "Health", wealth: "Wealth", wisdom: "Wisdom", joy: "Joy" } as const;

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

/** Your own words, set larger than anything Magnus says. */
function Quote({ l, small }: { l: BookLine; small?: boolean }) {
  const t = useTheme();
  const open = () => router.push(l.entryId ? `/entry/${l.entryId}` : `/item/${l.itemId}`);
  return (
    <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={`${weekdayName(l.day)}: ${l.text}`} style={({ pressed }) => ({ paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ fontFamily: font.heading, fontSize: small ? 18 : 21, lineHeight: small ? 26 : 30, color: t.ink }}>“{l.text}”</Text>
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
      {b.moved.length ? (
        <Panel icon="path" title="What moved">
          {b.moved.map((m, i) => (
            <View key={m.pillar ?? "none"} style={{ gap: 4 }}>
              {i ? <Divider /> : null}
              <Row gap={8} style={{ minHeight: 28 }}>{m.pillar ? <PillarMark pillar={m.pillar} size={20} /> : null}<Label color={t.ink}>{m.pillar ? PILLAR_NAME[m.pillar] : "Everything else"}</Label></Row>
              {m.things.map((x, j) => (
                <Row key={`${x.itemId}${j}`} gap={12} style={{ minHeight: 30 }}>
                  <Body style={{ flex: 1 }} numberOfLines={1}>{x.title}</Body>
                  {x.line ? <Muted>{x.line}</Muted> : null}
                </Row>
              ))}
              {m.more ? <Muted>and {m.more} more</Muted> : null}
            </View>
          ))}
        </Panel>
      ) : null}
    </>
  );
}

/** The week at the top of the Journal: enough to want to open it. */
export function YourWeek({ s, title }: { s: NonNullable<Shelf["latest"]>; title: string }) {
  const t = useTheme();
  const l = s.lines[0];
  const open = () => router.push(`/week-of/${s.to}`);
  return (
    <Panel tone="mind" icon="calendar-dots" title={title} line={spanLabel(s.from, s.to)} onPress={open}>
      <Pressable onPress={open} accessible={false} style={({ pressed }) => ({ gap: 10, opacity: pressed ? 0.7 : 1 })}>
        {l ? <Text numberOfLines={3} style={{ fontFamily: font.heading, fontSize: 18, lineHeight: 26, color: t.ink }}>“{l.text}”</Text> : null}
        {s.photos.length ? (
          <Row gap={6}>{s.photos.map((p) => <Image key={p.path} source={{ uri: p.link, cacheKey: p.path }} style={{ flex: 1, height: 76, borderRadius: 12, backgroundColor: t.sunk }} contentFit="cover" />)}</Row>
        ) : null}
      </Pressable>
    </Panel>
  );
}
