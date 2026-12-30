import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { Map, type MapRef } from "../components/Map";
import { Tile, type IconName } from "../components/Icon";
import { BackBar, Body, Button, Card, Chip, Empty, Field, H1, H3, Muted, Row, Screen, Section, Sheet } from "../components/ui";
import { emit, useTopic } from "../lib/bus";
import { hereNow } from "../lib/here";
import {
  addPlaceHere, askLocation, directionsTo, editPlace, itemsForPlace, openInMaps, removePlace, restorePlace, savedPlaces, syncGeofences, syncPlaces, writePlace,
} from "../lib/places";
import { distanceText, fitCamera, metres } from "../lib/placeText";
import type { Place } from "../lib/types";
import { useAutosave } from "../lib/useAutosave";

const KIND_LABEL: Record<Place["kind"], string> = { pin: "Pin", place: "Place", home: "Home", work: "Work" };
const KIND_ICON: Record<Place["kind"], IconName> = { pin: "map-pin", place: "flag", home: "house", work: "briefcase" };
const RADII = [100, 150, 300, 500];

/**
 * Your places: everything you pinned or picked, on a map and in a list. Open items at a place nudge you
 * when you arrive (place reminders). Rename, change how close counts as arrived, or remove.
 */
export default function Places() {
  const { focus } = useLocalSearchParams<{ focus?: string }>();
  useTopic("places", "items");
  const places = savedPlaces();
  const map = useRef<MapRef>(null);
  const [here, setHere] = useState<{ lat: number; lng: number } | null>(null);
  const [open, setOpen] = useState<Place | null>(null);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void syncPlaces().catch(() => {});
    void hereNow(60).then(setHere);
  }, []);
  useEffect(() => {
    const p = focus ? places.find((x) => x.id === focus) : null;
    if (p) { setOpen(p); void map.current?.setCameraPosition({ coordinates: { latitude: p.lat, longitude: p.lng }, zoom: 16, duration: 300 }).catch(() => {}); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, places.length]);

  const sorted = useMemo(() => (here ? [...places].sort((a, b) => metres(here, a) - metres(here, b)) : places), [places, here]);
  const camera = fitCamera(places.length ? places : here ? [here] : []);

  async function addHere() {
    if (!newName.trim()) return;
    setBusy("add");
    try {
      if (!(await askLocation(true))) Alert.alert("Place reminders need “Allow all the time”", "The place is saved. Allow location all the time in the phone's settings for arrival nudges.");
      await addPlaceHere(newName);
      setNewName("");
    } catch (e) { Alert.alert("Couldn't save it", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  return (
    <Screen header={<BackBar />}>
      <H1>Places</H1>
      <Muted>Pins and places you picked. Say “this is where I parked” in chat to pin a spot, or ask Magnus where something is.</Muted>

      <Map
        ref={map}
        style={{ height: 260, borderRadius: 16, overflow: "hidden" }}
        cameraPosition={camera ? { coordinates: { latitude: camera.lat, longitude: camera.lng }, zoom: camera.zoom } : undefined}
        markers={places.map((p) => ({ id: p.id, coordinates: { latitude: p.lat, longitude: p.lng }, title: p.name, snippet: p.note ?? p.address ?? undefined }))}
        properties={{ isMyLocationEnabled: !!here }}
        uiSettings={{ myLocationButtonEnabled: true, mapToolbarEnabled: false }}
        onMarkerClick={(m) => { const p = places.find((x) => x.id === m.id); if (p) setOpen(p); }}
      />

      <Row gap={8}>
        <Button small icon="magnifying-glass" title="Find a place" onPress={() => router.push("/place-pick")} />
        <Button small kind="secondary" icon="path" title="Today's route" onPress={() => router.push("/route")} />
      </Row>

      {places.length ? <Section icon="map-pin" title="Saved" /> : <Empty icon="map-pin" title="No places yet" line="Pin where you are, or find a place on the map." />}
      {sorted.map((p) => {
        const waiting = itemsForPlace(p).length;
        return (
          <Card key={p.id} onPress={() => setOpen(p)}>
            <Row gap={14}>
              <Tile name={KIND_ICON[p.kind]} size={42} />
              <View style={{ flex: 1 }}>
                <H3 numberOfLines={1}>{p.name}</H3>
                <Muted numberOfLines={2}>{[KIND_LABEL[p.kind], p.note ? `“${p.note}”` : null, p.address, waiting ? `${waiting} thing${waiting > 1 ? "s" : ""} to do here` : null].filter(Boolean).join(" · ")}</Muted>
              </View>
              {here ? <Muted>{distanceText(metres(here, p))}</Muted> : null}
            </Row>
          </Card>
        );
      })}

      <Section icon="flag" title="Name where you are" />
      <Card>
        <Muted>Stand at a place and name it. Anything you plan there nudges you when you arrive.</Muted>
        <Row gap={8}>
          <View style={{ flex: 1 }}><Field value={newName} onChangeText={setNewName} placeholder="e.g. Home, Office, DMart" /></View>
          <Button small title="Here" busy={busy === "add"} onPress={() => void addHere()} />
        </Row>
        <Button small kind="ghost" title="Re-check place reminders" onPress={() => void syncGeofences()} />
      </Card>

      {open ? <PlaceSheet place={open} onClose={() => setOpen(null)} /> : null}
    </Screen>
  );
}

function PlaceSheet({ place, onClose }: { place: Place; onClose: () => void }) {
  const [stored, setStored] = useState({ name: place.name, note: place.note ?? "" });
  // The name and note save themselves, however the sheet is closed.
  const words = useAutosave(stored, (w) => {
    const patch: { name?: string; note?: string | null } = {};
    if (w.name?.trim()) patch.name = w.name.trim();
    if (w.note !== undefined) patch.note = w.note.trim() || null;
    if (!Object.keys(patch).length) return;
    setStored((s) => ({ name: patch.name ?? s.name, note: patch.note !== undefined ? patch.note ?? "" : s.note }));
    return writePlace(place.id, patch);
  }, () => { emit("places"); void syncGeofences(); });
  const [radius, setRadius] = useState(place.radius);
  const [busy, setBusy] = useState<string | null>(null);
  const items = itemsForPlace(place);

  async function pickRadius(r: number) {
    const was = radius;
    setRadius(r);
    try { await words.flush(); await editPlace(place.id, { radius: r }); }
    catch (e) { setRadius(was); Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
  }
  async function remove() {
    setBusy("remove");
    try {
      await words.flush();
      const gone = await removePlace(place.id);
      onClose();
      Alert.alert("Removed", `${place.name} is gone${gone.itemIds.length ? ` and ${gone.itemIds.length} thing${gone.itemIds.length > 1 ? "s" : ""} no longer point at it` : ""}.`, [
        { text: "Undo", onPress: () => void restorePlace(place.id, gone.itemIds).catch(() => {}) },
        { text: "OK" },
      ]);
    } catch (e) { Alert.alert("Couldn't remove", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  return (
    <Sheet visible onClose={onClose} title={place.name}>
      <View style={{ gap: 10 }}>
        {place.address ? <Muted>{place.address}</Muted> : null}
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          <Button small icon="navigation-arrow" title="Take me there" onPress={() => directionsTo(place)} />
          <Button small kind="secondary" icon="arrow-square-out" title="Open in Maps" onPress={() => openInMaps(place)} />
        </Row>
        <Field label="Name" {...words.box("name")} maxLength={120} />
        <Field label="Note" {...words.box("note")} maxLength={300} placeholder="B2 near pillar 14" hint={words.hint} />
        <Muted>Arrived means within</Muted>
        <Row gap={6}>{RADII.map((r) => <Chip key={r} label={`${r} m`} selected={radius === r} onPress={() => void pickRadius(r)} />)}</Row>
        {items.length ? <Body>To do here: {items.slice(0, 5).map((i) => i.title).join(", ")}{items.length > 5 ? ` and ${items.length - 5} more` : ""}</Body> : null}
        <Row gap={8}>
          <Button kind="ghost" icon="trash" title="Remove" busy={busy === "remove"} onPress={() => void remove()} />
        </Row>
      </View>
    </Sheet>
  );
}
