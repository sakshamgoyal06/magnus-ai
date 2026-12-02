import { requestRecordingPermissionsAsync } from "expo-audio";
import { router } from "expo-router";
import React, { useState } from "react";
import { Linking, View } from "react-native";
import { SetupWizard } from "../components/SetupWizard";
import { Body, Button, Card, Field, H1, H3, Label, Muted, Row, Screen } from "../components/ui";
import { api, setConnection } from "../lib/api";
import { askCalendar } from "../lib/calendar";
import { setKv } from "../lib/db";
import { askNotificationPermission, scheduleRhythm } from "../lib/notify";
import { askLocation } from "../lib/places";
import { normaliseUrl, saveConnection } from "../lib/settings";
import { refreshItems } from "../lib/sync";
import { useTheme } from "../lib/theme";
import type { Status_ } from "../lib/types";

type Step = "welcome" | "connect" | "permissions" | "setup" | "done";

export default function Onboarding() {
  const [step, setStep] = useState<Step>("welcome");
  const [status, setStatus] = useState<Status_ | null>(null);

  return (
    <Screen>
      {step === "welcome" ? <Welcome next={() => setStep("connect")} /> : null}
      {step === "connect" ? <Connect next={(s) => { setStatus(s); setStep("permissions"); }} /> : null}
      {step === "permissions" ? <Permissions next={() => setStep(status?.setupDone ? "done" : "setup")} /> : null}
      {step === "setup" ? <SetupWizard onDone={() => setStep("done")} onSkip={() => setStep("done")} /> : null}
      {step === "done" ? <Done status={status} /> : null}
    </Screen>
  );
}

function Welcome({ next }: { next: () => void }) {
  const t = useTheme();
  return (
    <View style={{ gap: 20, paddingTop: 40 }}>
      <Row gap={6}>{(["health", "wealth", "wisdom", "joy"] as const).map((p) => <View key={p} style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: t.pillar[p] }} />)}</Row>
      <H1 style={{ fontSize: 40, lineHeight: 44 }}>LifeOS</H1>
      <Body style={{ fontSize: 18, lineHeight: 26 }}>Say it, type it, snap it or share it. Magnus files it, reminds you, and tells you what to do next.</Body>
      <Card>
        <Point title="Capture anything" line="Hindi, English or both. Voice, photos, links from any app. Works offline." />
        <Point title="Every change is a card" line="Edit or Undo anything Magnus does." />
        <Point title="One focus per pillar" line="Health, Wealth, Wisdom, Joy. What now? picks the next thing." />
        <Point title="Your lists, kept" line="Watch, songs, read, ideas, poetry, travel, food and more." />
      </Card>
      <Button title="Get started" onPress={next} />
    </View>
  );
}

function Point({ title, line }: { title: string; line: string }) {
  return <View style={{ gap: 2, paddingVertical: 4 }}><H3>{title}</H3><Muted>{line}</Muted></View>;
}

function Connect({ next }: { next: (s: Status_) => void }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function go() {
    setBusy(true); setErr(null);
    const c = { serverUrl: normaliseUrl(url), token: token.trim() };
    try {
      await api.health(c);
    } catch {
      setErr("Can't reach that address. Check the server URL and that the server is running.");
      setBusy(false); return;
    }
    try {
      const s = await api.status(c);
      await saveConnection(c);
      setConnection(c);
      void refreshItems(true).catch(() => {});
      next(s);
    } catch (e) {
      setErr(e instanceof Error && /signed in|401/i.test(e.message) ? "The server is up but the token doesn't match. Copy LIFEOS_OWNER_TOKEN again." : String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 16, paddingTop: 24 }}>
      <H1>Connect your server</H1>
      <Muted>LifeOS keeps your data on your own server, separate from the health app. Use the address and token from the setup steps.</Muted>
      <Field label="Server address" value={url} onChangeText={setUrl} placeholder="lifeos-production.up.railway.app" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      <Field label="Owner token" value={token} onChangeText={setToken} placeholder="Paste LIFEOS_OWNER_TOKEN" autoCapitalize="none" autoCorrect={false} secureTextEntry />
      {err ? <Card><Body>{err}</Body></Card> : null}
      <Button title="Connect" busy={busy} disabled={!url.trim() || token.trim().length < 24} onPress={() => void go()} />
      <Muted>The token is kept in the phone's secure storage.</Muted>
    </View>
  );
}

function Permissions({ next }: { next: () => void }) {
  const [got, setGot] = useState<Record<string, boolean>>({});
  const mark = (k: string, v: boolean) => setGot((g) => ({ ...g, [k]: v }));
  const rows: { key: string; title: string; why: string; ask: () => Promise<boolean>; optional?: boolean }[] = [
    { key: "notify", title: "Notifications", why: "Reminders, the morning brief, the shutdown nudge and the Pomodoro bell.", ask: askNotificationPermission },
    { key: "mic", title: "Microphone", why: "Hold the mic to send a voice note in Hindi, English or both.", ask: async () => (await requestRecordingPermissionsAsync()).granted },
    { key: "calendar", title: "Calendar", why: "Read today's events from the Google account on this phone, to plan around them and spot clashes.", ask: askCalendar },
    { key: "location", title: "Location (optional)", why: "Place reminders: “when I'm at DMart, buy atta”. Choose “Allow all the time” on the next screen.", ask: () => askLocation(true), optional: true },
  ];
  return (
    <View style={{ gap: 16, paddingTop: 24 }}>
      <H1>A few permissions</H1>
      <Muted>Each one is used only for what it says. You can change them later in Android settings.</Muted>
      {rows.map((r) => (
        <Card key={r.key}>
          <Row>
            <View style={{ flex: 1, gap: 2 }}><H3>{r.title}</H3><Muted>{r.why}</Muted></View>
            {got[r.key] ? <Label>Allowed</Label> : (
              <Button small kind="secondary" title={got[r.key] === false ? "Settings" : "Allow"}
                onPress={() => (got[r.key] === false ? void Linking.openSettings() : void r.ask().then((v) => mark(r.key, v)).catch(() => mark(r.key, false)))} />
            )}
          </Row>
        </Card>
      ))}
      <Button title="Continue" onPress={next} />
    </View>
  );
}

function Done({ status }: { status: Status_ | null }) {
  async function finish() {
    try {
      const { season } = await api.season();
      if (season) setKv("season", season);
      await scheduleRhythm(season).catch(() => {});
    } catch { /* offline: defaults */ }
    router.replace("/(tabs)/today");
  }
  return (
    <View style={{ gap: 16, paddingTop: 40 }}>
      <H1>You're set</H1>
      {status ? (
        <Card>
          <Label>On your server</Label>
          <Body>{status.items} items{status.imported ? `, ${status.imported} from Notion` : ""}. {status.goals} goals.</Body>
          {!status.speechToText ? <Muted>Voice notes need ELEVENLABS_API_KEY on the server. Until then they wait in the queue.</Muted> : null}
        </Card>
      ) : null}
      <Card>
        <H3>Try your first capture</H3>
        <Muted>“Add Past Lives to watch”, “kal 6 baje mummy ko call karna”, or share a song from Spotify.</Muted>
      </Card>
      <Card>
        <H3>Add the widget</H3>
        <Muted>Long-press your home screen → Widgets → LifeOS. The capture widget opens straight to the mic.</Muted>
      </Card>
      <Button title="Open Today" onPress={() => void finish()} />
    </View>
  );
}
