import Feather from "@expo/vector-icons/Feather";
import Constants from "expo-constants";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, AppState, Linking, Pressable, Share, Switch, View } from "react-native";
import { Body, Button, Card, Chip, Field, H1, H2, Label, Muted, Row, Screen, Sheet } from "../components/ui";
import { api, getConnection } from "../lib/api";
import { calendarAllowed, chosenCalendars, listCalendars, setChosenCalendars, askCalendar, type CalInfo } from "../lib/calendar";
import { getKv, outboxCount, outboxRetryNow } from "../lib/db";
import { scheduleRhythm } from "../lib/notify";
import { addPlaceHere, askLocation, removePlace, savedPlaces, syncGeofences } from "../lib/places";
import { serverOverride } from "../lib/auth";
import { emit } from "../lib/bus";
import { clearLocalJournal, journalApi } from "../lib/journal";
import { askGoogle, cachedGoogle, disconnectGoogle, FEATURE_LABEL, FEATURE_WHY, googleStatus, type GoogleFeature, type GoogleStatus } from "../lib/google";
import { clock, shortDate, spendsApi, type GmailMode } from "../lib/spends";
import { flush, refreshItems } from "../lib/sync";
import { useTheme } from "../lib/theme";
import type { Season, Status_ } from "../lib/types";

export default function Settings() {
  const t = useTheme();
  const conn = getConnection();
  const [status, setStatus] = useState<Status_ | null>(null);
  const [cals, setCals] = useState<CalInfo[]>([]);
  const [chosen, setChosen] = useState<string[] | null>(chosenCalendars());
  const [places, setPlaces] = useState(savedPlaces());
  const [placeName, setPlaceName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [google, setGoogle] = useState<GoogleStatus | null>(cachedGoogle());
  useEffect(() => {
    api.status().then(setStatus).catch(() => {});
    void googleStatus().then(setGoogle).catch(() => {});
    // Back from the Google sign-in page in the browser: show the new status.
    const sub = AppState.addEventListener("change", (st) => { if (st === "active") void googleStatus().then(setGoogle).catch(() => {}); });
    void calendarAllowed().then((ok) => { if (ok) void listCalendars().then(setCals); });
    return () => sub.remove();
  }, []);

  function toggleCal(id: string) {
    const all = cals.map((c) => c.id);
    const cur = chosen ?? all;
    const nextIds = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    const value = nextIds.length === all.length ? null : nextIds;
    setChosen(value); setChosenCalendars(value);
  }

  async function addPlace() {
    if (!placeName.trim()) return;
    setBusy("place");
    try {
      if (!(await askLocation(true))) { Alert.alert("Location is off", "Allow location “all the time” for place reminders."); return; }
      await addPlaceHere(placeName);
      setPlaces(savedPlaces()); setPlaceName("");
    } catch (e) { Alert.alert("Couldn't get your location", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  async function allow(f: GoogleFeature) {
    setBusy(`g:${f}`);
    try { await askGoogle(f); setGoogle(cachedGoogle()); }
    finally { setBusy(null); }
  }

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12}><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}>
      <H1>Settings</H1>

      <H2>Sync</H2>
      <Card>
        {serverOverride() ? <Muted numberOfLines={1}>Testing server: {conn?.serverUrl}</Muted> : null}
        {status ? <Muted>{status.items} items · {status.goals} goals · {status.timeZone}</Muted> : <Muted>Checking…</Muted>}
        <Muted>{outboxCount()} waiting to send</Muted>
        <Row gap={8}>
          <Button small kind="secondary" title="Sync now" busy={busy === "sync"} onPress={() => { setBusy("sync"); outboxRetryNow(); void Promise.all([flush(), refreshItems(true)]).finally(() => setBusy(null)); }} />
        </Row>
      </Card>

      <H2>Morning brief and Close the day</H2>
      <Muted>Times come from your season (You → Goals and season).</Muted>
      <Button small kind="secondary" title="Reschedule brief and Close the day" onPress={() => void scheduleRhythm(getKv<Season>("season")).then(() => Alert.alert("Done", "Morning brief and Close the day are set."))} />

      <H2>Calendars</H2>
      <Card>
        {cals.length ? cals.map((c) => (
          <Row key={c.id}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.color }} />
            <View style={{ flex: 1 }}><Body>{c.title}</Body><Muted>{c.account}</Muted></View>
            <Switch value={chosen ? chosen.includes(c.id) : true} onValueChange={() => toggleCal(c.id)} />
          </Row>
        )) : (
          <>
            <Muted>Calendar access is off. LifeOS reads the calendars synced to this phone; it never writes to them.</Muted>
            <Button small kind="secondary" title="Allow calendar" onPress={() => void askCalendar().then((ok) => { if (ok) void listCalendars().then(setCals); })} />
          </>
        )}
      </Card>

      <H2>Places</H2>
      <Card>
        <Muted>Stand at a place and name it. Items with that place nudge you when you arrive.</Muted>
        {places.map((p) => (
          <Row key={p.name}><Feather name="map-pin" size={14} color={t.muted} /><Body style={{ flex: 1 }}>{p.name}</Body>
            <Button small kind="ghost" title="Remove" onPress={() => void removePlace(p.name).then(() => setPlaces(savedPlaces()))} /></Row>
        ))}
        <Row gap={8}>
          <View style={{ flex: 1 }}><Field value={placeName} onChangeText={setPlaceName} placeholder="e.g. Home, Office, DMart" /></View>
          <Button small title="Here" busy={busy === "place"} onPress={() => void addPlace()} />
        </Row>
        <Button small kind="ghost" title="Re-check place reminders" onPress={() => void syncGeofences()} />
      </Card>

      <H2>Google</H2>
      <Card>
        {!google ? <Muted>Checking…</Muted> : !google.configured ? (
          <Muted>Google isn't set up on the server yet.</Muted>
        ) : (
          <>
            {google.needsReconnect ? (
              <View style={{ gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: t.critical }}>
                <Body style={{ color: t.critical }}>Google ended the sign-in{google.needsReconnectSince ? ` on ${shortDate(google.needsReconnectSince)}` : ""}. Gmail spends are paused until you reconnect.</Body>
                <Button small title="Reconnect Google" busy={busy === "g:gmail"} disabled={!!busy} onPress={() => void allow("gmail")} />
              </View>
            ) : null}
            {google.features.gmail && google.gmailReadAt ? <Muted>Gmail last read for spends {shortDate(google.gmailReadAt)}, {clock(google.gmailReadAt)}.</Muted> : null}
            <Muted>{google.connected ? `Using ${google.email ?? "your Google account"}. ` : ""}Each permission is asked for on its own, only when you want that feature. Google may say the app isn't verified: tap Advanced → Go to LifeOS.</Muted>
            {(Object.keys(FEATURE_LABEL) as GoogleFeature[]).map((f) => (
              <Row key={f}>
                <View style={{ flex: 1, gap: 2 }}><Body>{FEATURE_LABEL[f]}</Body><Muted>{FEATURE_WHY[f]}</Muted></View>
                {google.features[f] ? <Label>Allowed</Label> : <Button small kind="secondary" title="Allow" busy={busy === `g:${f}`} disabled={!!busy} onPress={() => void allow(f)} />}
              </Row>
            ))}
            {google.features.gmail ? <MoneyEmailSettings /> : null}
            {google.connected ? <Button small kind="ghost" title="Disconnect Google" onPress={() => Alert.alert("Disconnect Google?", "LifeOS stops reading and writing your Google data. Events already added stay on your calendar.", [
              { text: "Cancel" },
              { text: "Disconnect", style: "destructive", onPress: () => void disconnectGoogle().then(() => googleStatus().then(setGoogle)).catch((e) => Alert.alert("Google", String(e))) },
            ])} /> : null}
          </>
        )}
      </Card>

      <H2>Journal</H2>
      <Card>
        <Muted>Your journal lives only on your LifeOS server and this phone. It is never in the code or the health app.</Muted>
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          <Button small kind="secondary" title="Export" busy={busy === "export"} onPress={() => {
            setBusy("export");
            void journalApi.export().then((d) => Share.share({ title: "LifeOS journal", message: JSON.stringify(d, null, 1) }))
              .catch((e) => Alert.alert("Couldn't export", String(e))).finally(() => setBusy(null));
          }} />
          <Button small kind="ghost" title="Clear from this phone" onPress={() => { clearLocalJournal(); emit("journal"); Alert.alert("Cleared", "The server still has everything."); }} />
          <Button small kind="danger" title="Delete all" onPress={() => Alert.alert("Delete your whole journal?", "Every entry, thread and pattern is deleted from the server and this phone. This can't be undone.", [
            { text: "Cancel" },
            { text: "Delete everything", style: "destructive", onPress: () => void journalApi.deleteAll().then(() => { clearLocalJournal(); emit("journal"); })
              .catch((e) => Alert.alert("Couldn't delete", String(e))) },
          ])} />
        </Row>
      </Card>

      <H2>Health app</H2>
      <Card>
        <Muted>The health score comes in from the health app. Until it's linked, Today asks with one tap.</Muted>
      </Card>

      <H2>About</H2>
      <Card>
        <Body>LifeOS {Constants.expoConfig?.version ?? ""}</Body>
        <Pressable onPress={() => void Linking.openSettings()}><Muted style={{ textDecorationLine: "underline" }}>Android app settings and permissions</Muted></Pressable>
        <Label>Widgets</Label>
        <Muted>Long-press the home screen → Widgets → LifeOS: a capture bar, a Talk to Magnus button and a Today card. Talking, typing or a photo from a widget goes straight to Magnus without opening the app.</Muted>
      </Card>
    </Screen>
  );
}

/** How Magnus reads bank emails for Money: every hour, or only when you tap Check Gmail. Plus forgetting stored email lines. */
function MoneyEmailSettings() {
  const [mode, setMode] = useState<GmailMode | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { spendsApi.settings().then((r) => setMode(r.gmailMode)).catch(() => setMode("auto")); }, []);
  async function pick(m: GmailMode) {
    const before = mode;
    setMode(m);
    try { await spendsApi.setGmailMode(m); } catch (e) { setMode(before); Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
  }
  return (
    <View style={{ gap: 8 }}>
      <Label>Money from bank emails</Label>
      <Row style={{ flexWrap: "wrap" }}>
        <Chip label="Read every hour" selected={mode === "auto"} onPress={() => void pick("auto")} />
        <Chip label="Only when I tap" selected={mode === "tap"} onPress={() => void pick("tap")} />
      </Row>
      <Muted>Magnus reads only bank, card and UPI alert emails and keeps the amount, place, date and a short line. “Show the email” fetches it fresh and keeps nothing.</Muted>
      <Row gap={8} style={{ flexWrap: "wrap" }}>
        <Button small kind="secondary" title="Open Money" onPress={() => router.push("/spends")} />
        <Button small kind="ghost" title="Forget stored email lines" busy={busy} onPress={() => Alert.alert("Forget email lines?", "Amounts, places and dates stay. The short lines copied from emails are deleted.", [
          { text: "Cancel" },
          { text: "Forget", style: "destructive", onPress: () => { setBusy(true); void spendsApi.forgetEmail().catch((e) => Alert.alert("Couldn't", String(e))).finally(() => setBusy(false)); } },
        ])} />
      </Row>
    </View>
  );
}
