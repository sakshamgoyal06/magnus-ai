import { requestRecordingPermissionsAsync } from "expo-audio";
import { router } from "expo-router";
import React, { useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { SetupWizard } from "../components/SetupWizard";
import { Body, Button, Card, Chip, Field, H1, H3, Label, Muted, Row, Screen, Sheet } from "../components/ui";
import { account, builtInServer, cachedUser, deviceTimeZone, serverOverride, serverUrl, setServerOverride, signInWithGoogle, type User } from "../lib/auth";
import { api, getConnection, setConnection } from "../lib/api";
import { askCalendar } from "../lib/calendar";
import { setKv } from "../lib/db";
import { markOnboardingDone } from "../lib/onboarding";
import Feather from "@expo/vector-icons/Feather";
import { setVoiceLang, VOICE_LANGS, voiceLang, type VoiceLang } from "../lib/dictation";
import { askNotificationPermission, scheduleRhythm } from "../lib/notify";
import { askLocation } from "../lib/places";
import { normaliseUrl, saveConnection } from "../lib/settings";
import { refreshItems } from "../lib/sync";
import { useTheme } from "../lib/theme";
import type { Status_ } from "../lib/types";

/**
 * First run: "Continue with Google" (with an optional invite code), then the new-account setup:
 * what Magnus calls you and your time zone, phone permissions, pillars and lists, done.
 * Long-press the logo for the hidden server override, which also keeps the old owner-token connection.
 */
type Step = "welcome" | "signin" | "connect" | "profile" | "permissions" | "setup" | "tour" | "done";

/**
 * The journey: Welcome → sign in → you and preferences → permissions → pillars and lists → a short tour → done.
 * Already signed in (first launch after an update, a new phone, or Replay onboarding): the same journey, minus sign-in.
 */
export default function Onboarding() {
  const resuming = cachedUser();
  const signedIn = !!getConnection();
  const [step, setStep] = useState<Step>("welcome");
  const [status, setStatus] = useState<Status_ | null>(null);
  const [user, setUser] = useState<User | null>(resuming);
  const afterSignIn = (u: User | null) => setStep(u ? "profile" : "permissions");

  return (
    <Screen>
      {step === "welcome" ? <Welcome signedIn={signedIn} next={() => { if (!signedIn) return setStep("signin"); const u = cachedUser() ?? user; setUser(u); afterSignIn(u); }} /> : null}
      {step === "signin" ? <SignIn onSignedIn={(u) => { setUser(u); afterSignIn(u); }} onOwnerToken={() => setStep("connect")} /> : null}
      {step === "connect" ? <Connect back={() => setStep("signin")} next={(s) => { setStatus(s); setStep("permissions"); }} /> : null}
      {step === "profile" ? <Profile user={user} next={(u) => { setUser(u); setStep("permissions"); }} /> : null}
      {step === "permissions" ? <Permissions next={() => setStep("setup")} /> : null}
      {step === "setup" ? <SetupWizard onDone={() => setStep("tour")} onSkip={() => setStep("tour")} /> : null}
      {step === "tour" ? <Tour next={() => setStep("done")} /> : null}
      {step === "done" ? <Done status={status} user={user} /> : null}
    </Screen>
  );
}

function Welcome({ next, signedIn }: { next: () => void; signedIn: boolean }) {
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
      <Button title={signedIn ? "Let's set you up" : "Get started"} onPress={next} />
      {signedIn ? <Muted>About two minutes: you, a few permissions, your pillars and lists, and a quick tour.</Muted> : null}
    </View>
  );
}

function SignIn({ onSignedIn, onOwnerToken }: { onSignedIn: (u: User) => void; onOwnerToken: () => void }) {
  const t = useTheme();
  const [invite, setInvite] = useState("");
  const [showInvite, setShowInvite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [override, setOverride] = useState(false);
  const [server, setServer] = useState(serverOverride() ?? "");

  async function go() {
    setBusy(true); setErr(null);
    try {
      const r = await signInWithGoogle(invite);
      if (r.ok) { void refreshItems(true).catch(() => {}); onSignedIn(r.user); return; }
      if (r.reason === "invite_required") setShowInvite(true);
      if (r.reason !== "cancelled") setErr(r.message);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  return (
    <View style={{ gap: 20, paddingTop: 40 }}>
      <Pressable onLongPress={() => setOverride(true)} delayLongPress={1200} accessibilityLabel="LifeOS">
        <Row gap={6}>{(["health", "wealth", "wisdom", "joy"] as const).map((p) => <View key={p} style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: t.pillar[p] }} />)}</Row>
        <H1 style={{ fontSize: 40, lineHeight: 44, marginTop: 12 }}>LifeOS</H1>
      </Pressable>
      <Body style={{ fontSize: 18, lineHeight: 26 }}>Create your account or sign back in.</Body>
      <Card>
        <Label>What LifeOS asks for, and when</Label>
        <Point title="Now: your Google name and email" line="That's your account. Your captures, lists and journal belong to it and nobody else sees them." />
        <Point title="Next: phone permissions" line="Notifications, microphone, calendar and (optional) location, each with a reason. Skip any." />
        <Point title="Later: Google features" line="Calendar, Gmail or YouTube only when you first use them. Turn them off any time." />
      </Card>
      {showInvite
        ? <Field label="Invite code" value={invite} onChangeText={setInvite} placeholder="e.g. 7K2M-QX9P" autoCapitalize="characters" autoCorrect={false} />
        : <Pressable onPress={() => setShowInvite(true)} hitSlop={8}><Muted style={{ textDecorationLine: "underline" }}>Have an invite code?</Muted></Pressable>}
      {err ? <Card><Body>{err}</Body></Card> : null}
      <Button title="Continue with Google" icon="G" busy={busy} onPress={() => void go()} />
      {serverOverride() ? <Muted>Testing server: {serverUrl()}</Muted> : null}

      <Sheet visible={override} onClose={() => setOverride(false)} title="Server (testing)">
        <Muted>Leave empty to use the built-in server{builtInServer() ? ` (${builtInServer()})` : ""}.</Muted>
        <Field label="Server address" value={server} onChangeText={setServer} placeholder="lifeos-staging.up.railway.app" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
        <Row gap={8}>
          <Button small title="Save" style={{ flex: 1 }} onPress={() => { setServerOverride(server.trim() || null); setOverride(false); }} />
          <Button small kind="secondary" title="Use owner token" style={{ flex: 1 }} onPress={() => { setOverride(false); onOwnerToken(); }} />
        </Row>
      </Sheet>
    </View>
  );
}

/** Common zones first; anything else can be typed. */
const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Europe/London", "America/New_York", "America/Los_Angeles", "Asia/Singapore"];

function Profile({ user, next }: { user: User | null; next: (u: User) => void }) {
  const [name, setName] = useState(user?.name?.split(" ")[0] ?? "");
  const [tz, setTz] = useState(user?.timeZone || deviceTimeZone());
  const [lang, setLang] = useState<VoiceLang>(voiceLang());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const zones = Array.from(new Set([deviceTimeZone(), ...ZONES]));

  async function save() {
    setBusy(true); setErr(null);
    try { next(await account.update({ name: name.trim(), timeZone: tz.trim() })); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return (
    <View style={{ gap: 16, paddingTop: 24 }}>
      <H1>Hi{user?.name ? `, ${user.name.split(" ")[0]}` : ""}</H1>
      {user?.email ? <Muted>Signed in as {user.email}</Muted> : null}
      <Field label="What should Magnus call you?" value={name} onChangeText={setName} placeholder="Your first name or a nickname" autoCapitalize="words" />
      <View style={{ gap: 8 }}>
        <Label>Your time zone</Label>
        <Muted>Reminders, the morning brief and “today” follow this.</Muted>
        <Row style={{ flexWrap: "wrap" }}>{zones.map((z) => <Chip key={z} label={z.replace("_", " ")} selected={tz === z} onPress={() => setTz(z)} />)}</Row>
        <Field value={tz} onChangeText={setTz} placeholder="Region/City" autoCapitalize="none" autoCorrect={false} />
      </View>
      <View style={{ gap: 8 }}>
        <Label>How you'll talk to Magnus</Label>
        <Row style={{ flexWrap: "wrap" }}>{VOICE_LANGS.map((l) => <Chip key={l.code} label={l.label} selected={lang === l.code} onPress={() => { setVoiceLang(l.code); setLang(l.code); }} />)}</Row>
        <Muted>You can change all of this later from your profile.</Muted>
      </View>
      {err ? <Card><Body>{err}</Body></Card> : null}
      <Button title="Continue" busy={busy} disabled={!name.trim() || !tz.trim()} onPress={() => void save()} />
    </View>
  );
}

function Point({ title, line }: { title: string; line: string }) {
  return <View style={{ gap: 2, paddingVertical: 4 }}><H3>{title}</H3><Muted>{line}</Muted></View>;
}

/** The old owner-token connection, kept behind the hidden override until everyone is on Google sign-in. */
function Connect({ next, back }: { next: (s: Status_) => void; back: () => void }) {
  const [url, setUrl] = useState(serverUrl());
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
      <Button kind="ghost" title="Back to Google sign-in" onPress={back} />
    </View>
  );
}

function Permissions({ next }: { next: () => void }) {
  const [got, setGot] = useState<Record<string, boolean>>({});
  const mark = (k: string, v: boolean) => setGot((g) => ({ ...g, [k]: v }));
  const rows: { key: string; title: string; why: string; ask: () => Promise<boolean>; optional?: boolean }[] = [
    { key: "notify", title: "Notifications", why: "Reminders, the morning brief, the Close the day nudge and the Pomodoro bell.", ask: askNotificationPermission },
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

const TOUR: { icon: React.ComponentProps<typeof Feather>["name"]; title: string; line: string }[] = [
  { icon: "mic", title: "Tell Magnus anything", line: "The bar above the tabs takes typing, a held mic or a photo. Share links and songs to LifeOS from any app. Offline, it waits and sends later." },
  { icon: "check-square", title: "Every change is a card", line: "Magnus answers in Chat with a card for each thing it filed. Tap Edit to fix it or Undo to take it back." },
  { icon: "sun", title: "Today", line: "Your next thing, reminders and one focus per pillar. Stuck? What now? picks something that fits the time you have." },
  { icon: "bookmark", title: "Lists", line: "Watch, songs, read, ideas, travel, food and more. Free time? suggests something from them." },
  { icon: "feather", title: "Journal", line: "For feelings, not tasks. Write or talk; Magnus spots threads and patterns over time. It stays private to you." },
  { icon: "calendar", title: "Week and goals", line: "How the week went per pillar, and your season's focus goals." },
  { icon: "user", title: "Your profile", line: "The round button at the top right of every tab: your account, preferences, usage, version, and Replay onboarding." },
];

function Tour({ next }: { next: () => void }) {
  const t = useTheme();
  const [i, setI] = useState(0);
  const s = TOUR[i]!;
  const last = i === TOUR.length - 1;
  return (
    <View style={{ gap: 16, paddingTop: 24 }}>
      <Row gap={4}>{TOUR.map((_, k) => <View key={k} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: k <= i ? t.ink : t.line }} />)}</Row>
      <Label>Quick tour · {i + 1} of {TOUR.length}</Label>
      <Card>
        <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: t.sunk, alignItems: "center", justifyContent: "center" }}>
          <Feather name={s.icon} size={24} color={t.ink} />
        </View>
        <H1>{s.title}</H1>
        <Body style={{ fontSize: 17, lineHeight: 25 }}>{s.line}</Body>
      </Card>
      <Row gap={8}>
        {i > 0 ? <Button title="Back" kind="secondary" style={{ flex: 1 }} onPress={() => setI(i - 1)} /> : <Button title="Skip" kind="secondary" style={{ flex: 1 }} onPress={next} />}
        <Button title={last ? "Finish" : "Next"} style={{ flex: 2 }} onPress={() => (last ? next() : setI(i + 1))} />
      </Row>
    </View>
  );
}

function Done({ status, user }: { status: Status_ | null; user: User | null }) {
  async function finish() {
    if (user && !user.onboarded) await account.update({ onboarded: true }).catch(() => {});
    markOnboardingDone();
    try {
      const { season } = await api.season();
      if (season) setKv("season", season);
      await scheduleRhythm(season).catch(() => {});
    } catch { /* offline: defaults */ }
    if (router.canDismiss()) router.dismissAll(); // replayed from Profile
    router.replace("/(tabs)/today");
  }
  return (
    <View style={{ gap: 16, paddingTop: 40 }}>
      <H1>You're set{user?.name ? `, ${user.name.split(" ")[0]}` : ""}</H1>
      {status ? (
        <Card>
          <Label>On your server</Label>
          <Body>{status.items} items{status.imported ? `, ${status.imported} from Notion` : ""}. {status.goals} goals.</Body>
        </Card>
      ) : null}
      <Card>
        <H3>Try your first capture</H3>
        <Muted>“Add Past Lives to watch”, “kal 6 baje mummy ko call karna”, or share a song from Spotify.</Muted>
      </Card>
      <Card>
        <H3>Add the widget</H3>
        <Muted>Long-press your home screen → Widgets → LifeOS. Talk, type or snap from the home screen without opening the app.</Muted>
      </Card>
      <Button title="Open Today" onPress={() => void finish()} />
    </View>
  );
}
