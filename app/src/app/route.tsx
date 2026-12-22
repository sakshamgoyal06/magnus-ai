import { router } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, Text, View } from "react-native";
import { Map } from "../components/Map";
import { Icon, type IconName } from "../components/Icon";
import { BackBar, Button, Card, Chip, Empty, H1, H3, Mono, Muted, Row, Screen } from "../components/ui";
import { todaysEvents } from "../lib/calendar";
import { getKv, setKv } from "../lib/db";
import { fixNow, planRoute } from "../lib/places";
import { decodePolyline, distanceText, fitCamera, hhmm } from "../lib/placeText";
import { font, useTheme } from "../lib/theme";
import type { DayRoute, TravelMode } from "../lib/types";

const MODES: { mode: TravelMode; label: string; icon: IconName }[] = [
  { mode: "two_wheeler", label: "Bike", icon: "motorcycle" }, { mode: "drive", label: "Car", icon: "car" }, { mode: "walk", label: "Walk", icon: "person-simple-walk" },
];

/**
 * Today's route: today's things with a place, and calendar events with an address, in an order that keeps
 * fixed times and bunches the rest. Navigate opens Google Maps with every stop.
 */
export default function RouteScreen() {
  const t = useTheme();
  const [mode, setMode] = useState<TravelMode>(getKv<TravelMode>("route.mode") ?? "two_wheeler");
  const [skip, setSkip] = useState<string[]>([]);
  const [route, setRoute] = useState<DayRoute | null>(null);
  const [unplaced, setUnplaced] = useState<string[]>([]);
  const [origin, setOrigin] = useState<{ lat: number; lng: number } | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const plan = useCallback(async (m: TravelMode, sk: string[]) => {
    setBusy(true); setError(null);
    try {
      const here = origin ?? (await fixNow());
      setOrigin(here);
      const now = new Date();
      const events = (await todaysEvents(now).catch(() => []))
        .filter((e) => !e.allDay && e.location && e.end > now)
        .map((e) => ({ title: e.title, start: e.start.toISOString(), end: e.end.toISOString(), location: e.location! }));
      const out = await planRoute({ origin: here, mode: m, skip: sk, calendar: events });
      setRoute(out.route); setUnplaced(out.unplaced);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, [origin]);

  useEffect(() => { void plan(mode, skip); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const pickMode = (m: TravelMode) => { setMode(m); setKv("route.mode", m); void plan(m, skip); };
  const toggleSkip = (key: string) => { const next = skip.includes(key) ? skip.filter((k) => k !== key) : [...skip, key]; setSkip(next); void plan(mode, next); };

  const line = route?.polyline ? decodePolyline(route.polyline) : route && origin ? [origin, ...route.stops].map((p) => ({ latitude: p.lat, longitude: p.lng })) : [];
  const camera = fitCamera([...(origin ? [origin] : []), ...(route?.stops ?? [])]);

  return (
    <Screen header={<BackBar />}>
      <H1>Today's route</H1>
      <Row gap={6}>{MODES.map((m) => <Chip key={m.mode} icon={m.icon} label={m.label} selected={mode === m.mode} onPress={() => pickMode(m.mode)} />)}</Row>

      {route ? (
        <Map
          key={`${route.stops.length}-${mode}`}
          style={{ height: 280, borderRadius: 16, overflow: "hidden" }}
          cameraPosition={camera ? { coordinates: { latitude: camera.lat, longitude: camera.lng }, zoom: camera.zoom } : undefined}
          markers={route.stops.map((s) => ({ id: s.key, coordinates: { latitude: s.lat, longitude: s.lng }, title: `${s.order}. ${s.title}`, snippet: `${s.placeName} · ${hhmm(s.arriveAt)}` }))}
          polylines={line.length > 1 ? [{ id: "route", coordinates: line, color: t.action, width: 6 }] : []}
          properties={{ isMyLocationEnabled: true }}
          uiSettings={{ mapToolbarEnabled: false }}
        />
      ) : null}

      {busy ? <Row><ActivityIndicator color={t.muted} /><Muted>Working out the order…</Muted></Row> : null}
      {error ? <Muted>{error}</Muted> : null}

      {route && !busy ? (
        <>
          <Card>
            <H3>
              {route.stops.length} stop{route.stops.length > 1 ? "s" : ""} · {route.totalMin} min on the road · {route.totalKm} km
            </H3>
            {route.leaveBy ? <Muted>Leave by {hhmm(route.leaveBy)} to make {route.stops.find((s) => s.at)?.title ?? "the first fixed time"}.</Muted> : null}
            {route.estimated ? <Muted>Travel times are rough guesses: the map service isn't set up.</Muted> : null}
            <Button icon="navigation-arrow" title="Navigate in Google Maps" onPress={() => void Linking.openURL(route.navigateUrl)} />
            {route.stops.length > 10 ? <Muted>Google Maps takes 10 stops at a time; the rest stay listed here.</Muted> : null}
          </Card>
          {route.stops.map((s) => (
            <Card key={s.key}>
              <Row>
                <View style={{ width: 32, height: 32, borderRadius: 10, backgroundColor: t.raised, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ fontFamily: font.bodySemi, color: t.ink }}>{s.order}</Text>
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontFamily: font.bodySemi, fontSize: 16, color: t.ink }} numberOfLines={1}>{s.title}</Text>
                  <Muted numberOfLines={1}>{s.placeName}</Muted>
                </View>
                <Mono color={s.late ? t.critical : undefined}>{hhmm(s.arriveAt)}</Mono>
              </Row>
              <Row style={{ justifyContent: "space-between" }}>
                <Row gap={6} style={{ flex: 1 }}>
                  {s.late ? <Icon name="warning-circle" size={16} color={t.critical} /> : null}
                  <Muted style={{ flex: 1 }} color={s.late ? t.critical : undefined}>{[s.late ? "You'll be late" : null, `${s.travelMin} min`, distanceText(s.distanceM), s.at ? `at ${hhmm(s.at)}` : null].filter(Boolean).join(" · ")}</Muted>
                </Row>
                <Button small kind="secondary" icon="x" title="Skip" onPress={() => toggleSkip(s.key)} />
              </Row>
            </Card>
          ))}
        </>
      ) : null}

      {!route && !busy && !error ? (
        <Empty icon="path" title="Nothing with a place today" line="Open a to-do and tap Add a place, ask Magnus “which service center?”, or add an address to a calendar event."
          action={<Button small kind="secondary" icon="magnifying-glass" title="Find a place" onPress={() => router.push("/place-pick")} />} />
      ) : null}

      {skip.length ? <Pressable onPress={() => { setSkip([]); void plan(mode, []); }}><Muted>{skip.length} skipped · Bring them back</Muted></Pressable> : null}
      {unplaced.length ? <Muted>Couldn't find on the map: {unplaced.join(", ")}.</Muted> : null}
    </Screen>
  );
}
