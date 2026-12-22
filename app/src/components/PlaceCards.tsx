import { router } from "expo-router";
import React, { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { useTopic } from "../lib/bus";
import { cachedItem } from "../lib/db";
import { directionsTo, fixNow, openInMaps, placeById, savePick, savePlace, setItemPlace } from "../lib/places";
import { distanceText } from "../lib/placeText";
import { font, useTheme } from "../lib/theme";
import type { Card, Place, PlaceHit } from "../lib/types";
import { Icon, type IconName } from "./Icon";
import { Button, H3, IconButton, Muted, Row } from "./ui";

type PlaceCard = Extract<Card, { kind: "place" | "place_pin" | "place_choices" }>;

export function placeHeadline(c: PlaceCard): string {
  if (c.kind === "place") return c.created ? "Pinned where you are" : "Pin moved here";
  if (c.kind === "place_pin") return "Pin this spot?";
  return c.itemTitle ? `Which one, for “${c.itemTitle}”?` : `On the map: ${c.query}`;
}

/** The body and buttons of a place card in chat. Undo (whole message) stays on the ActionCard. */
export function PlaceCardBody({ card, undone }: { card: PlaceCard; undone: boolean }) {
  if (card.kind === "place") return <Pinned place={card.place} undone={undone} />;
  if (card.kind === "place_pin") return <PinAsk card={card} undone={undone} />;
  return <Choices card={card} undone={undone} />;
}

function Pinned({ place, undone }: { place: Place; undone: boolean }) {
  return (
    <>
      <Title text={place.name} struck={undone} />
      {place.note ? <Muted>“{place.note}”</Muted> : null}
      {!undone ? (
        <Row gap={6} style={{ flexWrap: "wrap" }}>
          <Link icon="navigation-arrow" label="Take me there" onPress={() => directionsTo(place, "walk")} />
          <Link icon="map-trifold" label="See on map" onPress={() => router.push(`/places?focus=${place.id}`)} />
        </Row>
      ) : null}
    </>
  );
}

function PinAsk({ card, undone }: { card: Extract<Card, { kind: "place_pin" }>; undone: boolean }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Place | null>(null);
  async function pin() {
    setBusy(true);
    try {
      const here = await fixNow();
      const { place } = await savePlace({ name: card.name, note: card.note, ...here, source: "pin", kind: "pin", itemId: card.itemId });
      setDone(place);
    } catch (e) { Alert.alert("Couldn't pin it", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  if (done) return <Pinned place={done} undone={undone} />;
  return (
    <>
      <Title text={card.name} struck={undone} />
      {card.note ? <Muted>“{card.note}”</Muted> : null}
      {!undone ? (
        <Row gap={6} style={{ flexWrap: "wrap" }}>
          <Link icon="map-pin" label={busy ? "Finding you…" : "Pin where I am"} disabled={busy} onPress={() => void pin()} />
          <Link icon="map-trifold" label="Pick on the map" onPress={() => router.push(`/place-pick?name=${encodeURIComponent(card.name)}${card.itemId ? `&itemId=${card.itemId}` : ""}`)} />
        </Row>
      ) : null}
    </>
  );
}

function Choices({ card, undone }: { card: Extract<Card, { kind: "place_choices" }>; undone: boolean }) {
  const t = useTheme();
  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<Place | null>(null);
  async function pick(hit: PlaceHit) {
    setBusy(hit.googlePlaceId);
    try { setPicked((await savePick(hit, card.itemId)).place); }
    catch (e) { Alert.alert("Couldn't save the place", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }
  const searchMap = () => router.push(`/place-pick?q=${encodeURIComponent(card.query)}${card.itemId ? `&itemId=${card.itemId}` : ""}`);
  if (picked) {
    return (
      <>
        <Title text={picked.name} struck={undone} />
        <Muted>{[picked.address, card.itemTitle ? `Saved for “${card.itemTitle}”` : "Saved to your places"].filter(Boolean).join(" · ")}</Muted>
        <Row gap={6} style={{ flexWrap: "wrap" }}>
          <Link icon="navigation-arrow" label="Take me there" onPress={() => directionsTo(picked)} />
          <Link icon="pencil-simple" label="Change" onPress={() => { setPicked(null); }} />
        </Row>
      </>
    );
  }
  return (
    <>
      {card.error && !card.choices.length ? <Muted>{card.error}</Muted> : null}
      {card.choices.map((h) => (
        <Pressable
          key={h.googlePlaceId} disabled={undone || !!busy} onPress={() => void pick(h)} accessibilityRole="button"
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: t.line, opacity: pressed || busy === h.googlePlaceId ? 0.6 : 1 })}
        >
          <Icon name="map-pin" size={16} color={t.muted} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontFamily: font.bodySemi, fontSize: 16, color: t.ink }} numberOfLines={1}>{h.name}</Text>
            <Muted numberOfLines={2}>{[h.type, distanceText(h.distanceM), h.address].filter(Boolean).join(" · ")}</Muted>
          </View>
          <IconButton icon="arrow-square-out" size={18} color={t.muted} label={`Open ${h.name} in Google Maps`} onPress={() => openInMaps(h)} />
        </Pressable>
      ))}
      {!undone ? (
        <Row gap={6} style={{ flexWrap: "wrap" }}>
          {card.choices.length ? <Muted style={{ flex: 1 }}>{busy ? "Saving…" : "Tap the right one."}</Muted> : null}
          <Link icon="magnifying-glass" label="Search the map" onPress={searchMap} />
        </Row>
      ) : null}
    </>
  );
}

function Title({ text, struck }: { text: string; struck: boolean }) {
  return <H3 style={{ textDecorationLine: struck ? "line-through" : "none" }}>{text}</H3>;
}

function Link({ icon, label, onPress, disabled }: { icon: IconName; label: string; onPress: () => void; disabled?: boolean }) {
  return <Button small kind="secondary" icon={icon} title={label} onPress={onPress} disabled={disabled} style={{ alignSelf: "flex-start" }} />;
}

/** The place row on an item: where it happens, Take me there, change or remove it, or find it on the map. */
export function ItemPlaceRow({ item: given }: { item: import("../lib/types").Item }) {
  useTopic("items", "places");
  const t = useTheme();
  const item = cachedItem(given.id) ?? given;
  const place = placeById(item.place_id);
  const [busy, setBusy] = useState(false);
  const pick = () => router.push(`/place-pick?itemId=${item.id}&q=${encodeURIComponent(item.place ?? item.title)}`);
  async function unlink() {
    setBusy(true);
    try { await setItemPlace(item.id, null); } catch (e) { Alert.alert("Couldn't change it", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  if (place) {
    return (
      <View style={{ gap: 8 }}>
        <Row><Icon name="map-pin" size={18} color={t.muted} /><H3 style={{ flex: 1 }}>{place.name}</H3></Row>
        {place.address || place.note ? <Muted numberOfLines={2}>{[place.note ? `“${place.note}”` : null, place.address].filter(Boolean).join(" · ")}</Muted> : null}
        <Row gap={6} style={{ flexWrap: "wrap" }}>
          <Link icon="navigation-arrow" label="Take me there" onPress={() => directionsTo(place)} />
          <Link icon="pencil-simple" label="Change" onPress={pick} />
          <Link icon="x" label="Remove" disabled={busy} onPress={() => void unlink()} />
        </Row>
      </View>
    );
  }
  if (item.place) {
    return (
      <Row style={{ justifyContent: "space-between" }}>
        <Icon name="map-pin" size={18} color={t.muted} /><H3 style={{ flex: 1 }}>{item.place}</H3>
        <Link icon="magnifying-glass" label="Find on map" onPress={pick} />
      </Row>
    );
  }
  if (!["todo", "reminder", "event", "shopping", "follow_up", "list_item"].includes(item.type)) return null;
  return <Link icon="map-pin" label="Add a place" onPress={pick} />;
}
