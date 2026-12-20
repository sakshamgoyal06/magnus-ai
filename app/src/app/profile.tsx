import Feather from "@expo/vector-icons/Feather";
import Constants from "expo-constants";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { Body, Button, Card, Chip, Field, H1, H2, Label, Mono, Muted, Row, Screen, Sheet } from "../components/ui";
import { getConnection } from "../lib/api";
import { account, cachedUser, DELETE_PHRASE, deviceTimeZone, type Me } from "../lib/auth";
import { useTopic } from "../lib/bus";
import { getKv, outboxCount } from "../lib/db";
import { setVoiceEngine, setVoiceLang, VOICE_LANGS, voiceEngine, voiceLang, type VoiceEngine, type VoiceLang } from "../lib/dictation";
import { font, useTheme } from "../lib/theme";

/** Version from app.json; build is the GitHub Actions run number that made this APK (same as the APK's file name). */
const APP_VERSION = Constants.expoConfig?.version ?? "?";
const APP_BUILD = process.env.EXPO_PUBLIC_BUILD_NUMBER
  ? `${process.env.EXPO_PUBLIC_BUILD_NUMBER} (code ${Constants.expoConfig?.android?.versionCode ?? "?"})`
  : `dev (code ${Constants.expoConfig?.android?.versionCode ?? "?"})`;
const APP_COMMIT = (process.env.EXPO_PUBLIC_COMMIT ?? "").slice(0, 7);

const USAGE: [keyof Me["usage"]["today"], string][] = [["captures", "Captures"], ["journal", "Journal entries"], ["aiReads", "AI reads"], ["drafts", "Drafts"]];

/** One menu for everything about you that isn't today: Magnus's picture of you, goals, people, money, settings. */
const MENU: [React.ComponentProps<typeof Feather>["name"], string, string, "/about" | "/goals" | "/people" | "/spends" | "/settings" | "/lessons" | "/knows"][] = [
  ["user", "What Magnus knows about you", "About you, and your goal and what matters for each pillar. Magnus reads this before every reply.", "/about"],
  ["target", "Goals and season", "North star, one focus per pillar, non-negotiables, day times.", "/goals"],
  ["users", "People", "Who Magnus knows about, birthdays, what they've seen and want.", "/people"],
  ["credit-card", "Money", "Spends from chat and bank emails, and what to check.", "/spends"],
  ["settings", "Settings and connections", "Google, calendars, places, health app, sync, widgets.", "/settings"],
  ["book-open", "What Magnus learned", "Where things go, learned from your moves.", "/lessons"],
  ["compass", "What What now has learned", "What you tend to start and skip, what it reads from your phone, and a way to forget it.", "/knows"],
];

/** You: who you are (Google), the menu, preferences, today's usage, sign out, export, delete. */
export default function Profile() {
  const t = useTheme();
  useTopic("account");
  const [me, setMe] = useState<Me | null>(() => { const u = cachedUser(); const usage = getKv<Me["usage"]>("auth.usage"); return u ? { user: u, usage: usage ?? (null as never) } : null; });
  const [name, setName] = useState(me?.user.name ?? "");
  const [tz, setTz] = useState(me?.user.timeZone ?? deviceTimeZone());
  const [lang, setLang] = useState<VoiceLang>(voiceLang());
  const [engine, setEngineState] = useState<VoiceEngine>(voiceEngine());
  const [busy, setBusy] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    void account.me().then((m) => { setMe(m); setName(m.user.name ?? ""); setTz(m.user.timeZone ?? deviceTimeZone()); }).catch(() => {});
  }, []);

  const u = me?.user;
  const dirty = !!u && (name.trim() !== (u.name ?? "") || tz.trim() !== (u.timeZone ?? ""));

  async function save() {
    setBusy("save");
    try { const user = await account.update({ name: name.trim(), timeZone: tz.trim() }); setMe((m) => (m ? { ...m, user } : m)); }
    catch (e) { Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  function signOut(everywhere: boolean) {
    const waiting = outboxCount();
    Alert.alert(everywhere ? "Sign out on every device?" : "Sign out of this phone?",
      `${everywhere ? "Every phone signed in to this account is signed out. " : ""}Your data stays in your account.${waiting ? ` ${waiting} thing${waiting === 1 ? "" : "s"} not yet sent from this phone will be lost.` : ""}`, [
      { text: "Cancel" },
      { text: "Sign out", style: "destructive", onPress: () => void (everywhere ? account.signOutEverywhere() : account.signOut())
        .catch((e) => Alert.alert("Couldn't sign out", e instanceof Error ? e.message : String(e))) },
    ]);
  }

  async function deleteAccount() {
    setBusy("delete");
    try { await account.deleteAccount(typed.trim().toLowerCase()); setDeleting(false); }
    catch (e) { Alert.alert("Couldn't delete", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  const initial = (u?.name || u?.email || "Me").trim().charAt(0).toUpperCase();

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}>
      <Row gap={14}>
        <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: t.action, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontFamily: font.headingBold, fontSize: 28, color: t.actionInk }}>{initial}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <H1 numberOfLines={1}>{u?.name || "Profile"}</H1>
          <Muted numberOfLines={1}>{u?.email ?? (getConnection() ? "Owner connection, no Google account" : "Not signed in")}</Muted>
        </View>
      </Row>

      {u ? (
        <Card>
          <Label>Account</Label>
          <Row><Body style={{ flex: 1 }}>Signed in with</Body><Muted>Google</Muted></Row>
          <Row><Body style={{ flex: 1 }}>Role</Body><Muted>{u.role === "admin" ? "Admin" : "Member"}</Muted></Row>
          <Row><Body style={{ flex: 1 }}>User ID</Body><Mono selectable style={{ fontSize: 12 }}>{u.id}</Mono></Row>
        </Card>
      ) : null}

      <Card>
        {MENU.map(([icon, label, line, href], n) => (
          <Pressable key={href} onPress={() => router.push(href)} accessibilityRole="button" accessibilityLabel={label}
            style={({ pressed }) => ({ paddingVertical: 10, gap: 2, opacity: pressed ? 0.7 : 1, borderTopWidth: n ? 1 : 0, borderTopColor: t.line })}>
            <Row><Feather name={icon} size={18} color={t.ink} /><Body style={{ flex: 1 }}>{label}</Body><Feather name="chevron-right" size={18} color={t.muted} /></Row>
            <Muted>{line}</Muted>
          </Pressable>
        ))}
      </Card>

      <H2>Preferences</H2>
      <Card>
        <Field label="What Magnus calls you" value={name} onChangeText={setName} autoCapitalize="words" />
        <Field label="Time zone" value={tz} onChangeText={setTz} autoCapitalize="none" autoCorrect={false} hint={`This phone says ${deviceTimeZone()}. Reminders, the brief and “today” follow this.`} />
        {u ? <Button small title="Save" disabled={!dirty} busy={busy === "save"} onPress={() => void save()} /> : null}
        <Label>Voice</Label>
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          {VOICE_LANGS.map((l) => <Chip key={l.code} label={l.label} selected={lang === l.code} onPress={() => { setVoiceLang(l.code); setLang(l.code); }} />)}
        </Row>
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          {([["auto", "Live (best for Hinglish)"], ["phone", "Phone only"]] as const).map(([k, label]) => (
            <Chip key={k} label={label} selected={engine === k} onPress={() => { setVoiceEngine(k); setEngineState(k); }} />
          ))}
        </Row>
        <Muted>{engine === "auto"
          ? "Live voice streams to Soniox when you're online (Hindi words come out in Hindi script). Offline, the phone's Google voice takes over."
          : "Uses only the phone's Google voice: free and works offline, weaker at Hinglish."}</Muted>
      </Card>

      {me?.usage ? (
        <>
          <H2>Today's usage</H2>
          <Card>
            {USAGE.map(([k, label]) => (
              <Row key={k}><Body style={{ flex: 1 }}>{label}</Body><Muted>{me.usage.today[k] ?? 0} of {me.usage.limits[k] ?? "∞"}</Muted></Row>
            ))}
            <Muted>Limits reset at midnight in your time zone. Captures over the limit wait on this phone and send later.</Muted>
          </Card>
        </>
      ) : null}

      {u?.role === "admin" ? <Card onPress={() => router.push("/admin")}><Row><Feather name="users" size={18} color={t.ink} /><Body style={{ flex: 1 }}>Admin: users and invites</Body><Feather name="chevron-right" size={18} color={t.muted} /></Row></Card> : null}

      <H2>Your data</H2>
      <Card>
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          <Button small kind="secondary" title="Export my data" busy={busy === "export"} onPress={() => {
            setBusy("export");
            void account.exportAll().catch((e) => Alert.alert("Couldn't export", e instanceof Error ? e.message : String(e))).finally(() => setBusy(null));
          }} />
          <Button small kind="ghost" title="Sign out" onPress={() => signOut(false)} />
          {u ? <Button small kind="ghost" title="Sign out everywhere" onPress={() => signOut(true)} /> : null}
        </Row>
        {u ? <Button small kind="danger" title="Delete account" onPress={() => { setTyped(""); setDeleting(true); }} /> : null}
      </Card>

      <H2>About</H2>
      <Card>
        <Row><Body style={{ flex: 1 }}>Version</Body><Mono selectable>{APP_VERSION}</Mono></Row>
        <Row><Body style={{ flex: 1 }}>Build</Body><Mono selectable>{APP_BUILD}</Mono></Row>
        {APP_COMMIT ? <Row><Body style={{ flex: 1 }}>Code</Body><Mono selectable>{APP_COMMIT}</Mono></Row> : null}
        <Button small kind="secondary" title="Replay onboarding" onPress={() => router.push("/onboarding")} />
      </Card>

      <Sheet visible={deleting} onClose={() => setDeleting(false)} title="Delete your account">
        <Body>Everything is deleted from the server: items, lists, goals, journal, spends and your Google connection. This can't be undone. Export first if you want a copy.</Body>
        <Field label={`Type “${DELETE_PHRASE}” to confirm`} value={typed} onChangeText={setTyped} autoCapitalize="none" autoCorrect={false} placeholder={DELETE_PHRASE} />
        <Button kind="danger" title="Delete forever" busy={busy === "delete"} disabled={typed.trim().toLowerCase() !== DELETE_PHRASE} onPress={() => void deleteAccount()} />
        <Button kind="ghost" title="Cancel" onPress={() => setDeleting(false)} />
      </Sheet>
    </Screen>
  );
}
