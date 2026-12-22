import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Map, type MapRef } from "../components/Map";
import { Button, Field, Muted, Row } from "../components/ui";
import { hereNow } from "../lib/here";
import { canSearch, fixNow, openInMaps, savePlace, searchPlaces } from "../lib/places";
import { distanceText } from "../lib/placeText";
import { font, useTheme } from "../lib/theme";
import type { PlaceHit } from "../lib/types";

/** What's chosen on the map: a search result (with Google's id), a place tapped on the map, or a dropped pin. */
interface Chosen { name: string; lat: number; lng: number; address?: string | null; googlePlaceId?: string | null; mapsUrl?: string | null; source: "search" | "map" }

/**
 * Find a place on the map: search, tap a place on the map, or long-press to drop your own pin, then
 * Use this place. With an item, the item points at the place; otherwise it's saved to your places.
 */
export default function PlacePick() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ q?: string; itemId?: string; name?: string }>();
  const map = useRef<MapRef>(null);
  const [q, setQ] = useState(params.q ?? "");
  const [center, setCenter] = useState<{ lat: number; lng: number } | null>(null);
  const [results, setResults] = useState<PlaceHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [name, setName] = useState(params.name ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const here = (await hereNow(60)) ?? (await fixNow().catch(() => null));
      if (here) { setCenter(here); move(here, 14); }
      if (params.q) void search(params.q, here);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function move(p: { lat: number; lng: number }, zoom = 15) {
    void map.current?.setCameraPosition({ coordinates: { latitude: p.lat, longitude: p.lng }, zoom, duration: 400 }).catch(() => {});
  }

  async function search(text = q, near = center) {
    if (!text.trim()) return;
    if (!canSearch()) { setError("Map search isn't set up on the server yet. Long-press the map to drop a pin."); return; }
    setSearching(true); setError(null);
    try {
      const hits = await searchPlaces(text.trim(), near);
      setResults(hits);
      if (!hits.length) setError("Nothing matched. Try other words, or long-press the map to drop a pin.");
      else if (hits[0]) move(hits[0], 13);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSearching(false); }
  }

  function choose(c: Chosen) {
    setChosen(c);
    if (!params.name) setName(c.name);
    move(c, 16);
  }

  async function use() {
    if (!chosen) return;
    setSaving(true);
    try {
      await savePlace({
        name: name.trim() || chosen.name, lat: chosen.lat, lng: chosen.lng, source: chosen.source,
        address: chosen.address ?? null, googlePlaceId: chosen.googlePlaceId ?? null, mapsUrl: chosen.mapsUrl ?? null,
        itemId: params.itemId ?? null,
      });
      router.back();
    } catch (e) { Alert.alert("Couldn't save the place", e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }

  const markers = [
    ...results.map((h) => ({ id: h.googlePlaceId, coordinates: { latitude: h.lat, longitude: h.lng }, title: h.name, snippet: h.address ?? undefined })),
    ...(chosen && !chosen.googlePlaceId ? [{ id: "chosen", coordinates: { latitude: chosen.lat, longitude: chosen.lng }, title: chosen.name }] : []),
  ];

  return (
    <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top }}>
      <Row style={{ paddingHorizontal: 12, paddingVertical: 8 }} gap={10}>
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: t.sunk, borderRadius: 14, paddingHorizontal: 12 }}>
          <Feather name="search" size={16} color={t.muted} />
          <TextInput
            value={q} onChangeText={setQ} onSubmitEditing={() => void search()} returnKeyType="search" autoFocus={!params.q}
            placeholder="Search places: service center, Toit, dentist" placeholderTextColor={t.muted}
            style={{ flex: 1, minHeight: 44, fontFamily: font.body, fontSize: 15, color: t.ink }}
          />
          {searching ? <ActivityIndicator color={t.muted} /> : null}
        </View>
      </Row>

      <Map
        ref={map}
        style={{ flex: 1, marginHorizontal: 12, borderRadius: 16, overflow: "hidden", minHeight: 220 }}
        cameraPosition={center ? { coordinates: { latitude: center.lat, longitude: center.lng }, zoom: 14 } : undefined}
        markers={markers}
        properties={{ isMyLocationEnabled: !!center }}
        uiSettings={{ myLocationButtonEnabled: true, mapToolbarEnabled: false, zoomControlsEnabled: false }}
        onMarkerClick={(m) => {
          const h = results.find((r) => r.googlePlaceId === m.id);
          if (h) choose({ ...h, source: "search" });
        }}
        onPOIClick={(e) => {
          if (e.coordinates.latitude == null || e.coordinates.longitude == null) return;
          choose({ name: e.name.replace(/\n/g, " "), lat: e.coordinates.latitude, lng: e.coordinates.longitude, source: "map" });
        }}
        onMapLongClick={(e) => {
          if (e.coordinates.latitude == null || e.coordinates.longitude == null) return;
          choose({ name: params.name || "Pinned spot", lat: e.coordinates.latitude, lng: e.coordinates.longitude, source: "map" });
        }}
      />

      <View style={{ maxHeight: "45%", paddingBottom: insets.bottom + 8 }}>
        {chosen ? (
          <View style={{ padding: 16, gap: 10 }}>
            <Field label="Name" value={name} onChangeText={setName} placeholder={chosen.name} />
            {chosen.address ? <Muted>{chosen.address}</Muted> : <Muted>Pinned on the map</Muted>}
            <Row gap={8}>
              <Button title={params.itemId ? "Use this place" : "Save this place"} busy={saving} onPress={() => void use()} style={{ flex: 1 }} />
              <Button kind="ghost" title="Back to list" onPress={() => setChosen(null)} />
            </Row>
          </View>
        ) : (
          <ScrollView contentContainerStyle={{ padding: 12, gap: 4 }} keyboardShouldPersistTaps="handled">
            {error ? <Muted>{error}</Muted> : null}
            {!results.length && !error ? <Muted>Search, tap a place on the map, or long-press anywhere to drop a pin.</Muted> : null}
            {!results.length ? (
              <Button small kind="secondary" title="Use where I am" style={{ alignSelf: "flex-start", marginTop: 4 }}
                onPress={() => void fixNow().then((here) => choose({ name: params.name || "Here", ...here, source: "map" }))
                  .catch((e: unknown) => Alert.alert("Couldn't find you", e instanceof Error ? e.message : String(e)))} />
            ) : null}
            {results.map((h) => (
              <Pressable key={h.googlePlaceId} onPress={() => choose({ ...h, source: "search" })} accessibilityRole="button"
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.line, opacity: pressed ? 0.7 : 1 })}>
                <Feather name="map-pin" size={16} color={t.muted} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.ink }} numberOfLines={1}>{h.name}</Text>
                  <Muted numberOfLines={2}>{[h.type, distanceText(h.distanceM), h.address].filter(Boolean).join(" · ")}</Muted>
                </View>
                <Pressable onPress={() => openInMaps(h)} hitSlop={10} accessibilityLabel={`Open ${h.name} in Google Maps`}>
                  <Feather name="external-link" size={16} color={t.muted} />
                </Pressable>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>
    </View>
  );
}
