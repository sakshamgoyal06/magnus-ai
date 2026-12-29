import Constants from "expo-constants";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert } from "react-native";
import { BackBar, Body, Button, Chip, Field, H1, Label, Mono, Muted, Panel, Row, Screen, Sheet } from "../components/ui";
import { account, cachedUser, DELETE_PHRASE, deviceTimeZone, type Me } from "../lib/auth";
import { useTopic } from "../lib/bus";
import { getKv, outboxCount } from "../lib/db";
import { setVoiceLang, VOICE_LANGS, voiceLang, type VoiceLang } from "../lib/dictation";

/** Version from app.json; build is the GitHub Actions run number that made this APK (same as the APK's file name). */
const APP_VERSION = Constants.expoConfig?.version ?? "?";
const APP_BUILD = process.env.EXPO_PUBLIC_BUILD_NUMBER
  ? `${process.env.EXPO_PUBLIC_BUILD_NUMBER} (code ${Constants.expoConfig?.android?.versionCode ?? "?"})`
  : `dev (code ${Constants.expoConfig?.android?.versionCode ?? "?"})`;
const APP_COMMIT = (process.env.EXPO_PUBLIC_COMMIT ?? "").slice(0, 7);

const USAGE: [keyof Me["usage"]["today"], string][] = [["captures", "Captures"], ["journal", "Journal entries"], ["aiReads", "AI reads"], ["drafts", "Drafts"]];

/** Account and app: what Magnus calls you, the voice and time zone it uses, today's usage, your data, sign out, delete, version. */
export default function Account() {
  useTopic("account");
  const [me, setMe] = useState<Me | null>(() => { const u = cachedUser(); const usage = getKv<Me["usage"]>("auth.usage"); return u ? { user: u, usage: usage ?? (null as never) } : null; });
  const [name, setName] = useState(me?.user.name ?? "");
  const [tz, setTz] = useState(me?.user.timeZone ?? deviceTimeZone());
  const [lang, setLang] = useState<VoiceLang>(voiceLang());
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

  return (
    <Screen header={<BackBar />}>
      <H1>Account and app</H1>

      <Panel icon="sliders-horizontal" title="Preferences">
        <Field label="What Magnus calls you" value={name} onChangeText={setName} autoCapitalize="words" />
        <Field label="Time zone" value={tz} onChangeText={setTz} autoCapitalize="none" autoCorrect={false} hint={`This phone says ${deviceTimeZone()}. Reminders, the brief and “today” follow this.`} />
        {u ? <Button small title="Save" disabled={!dirty} busy={busy === "save"} onPress={() => void save()} /> : null}
        <Label>Voice</Label>
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          {VOICE_LANGS.map((l) => <Chip key={l.code} label={l.label} selected={lang === l.code} onPress={() => { setVoiceLang(l.code); setLang(l.code); }} />)}
        </Row>
      </Panel>

      {me?.usage ? (
        <Panel icon="chart-bar" title="Today's usage">
            {USAGE.map(([k, label]) => (
              <Row key={k}><Body style={{ flex: 1 }}>{label}</Body><Muted>{me.usage.today[k] ?? 0} of {me.usage.limits[k] ?? "∞"}</Muted></Row>
            ))}
            <Muted>Limits reset at midnight in your time zone. Captures over the limit wait on this phone and send later.</Muted>
        </Panel>
      ) : null}

      <Panel icon="user" title="Your data">
        {u ? <Row><Body style={{ flex: 1 }}>Signed in with Google</Body><Muted>{u.role === "admin" ? "Admin" : "Member"}</Muted></Row> : null}
        {u ? <Row><Body style={{ flex: 1 }}>User ID</Body><Mono selectable style={{ fontSize: 13 }}>{u.id}</Mono></Row> : null}
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          <Button small kind="secondary" title="Export my data" busy={busy === "export"} onPress={() => {
            setBusy("export");
            void account.exportAll().catch((e) => Alert.alert("Couldn't export", e instanceof Error ? e.message : String(e))).finally(() => setBusy(null));
          }} />
          <Button small kind="ghost" title="Sign out" onPress={() => signOut(false)} />
          {u ? <Button small kind="ghost" title="Sign out everywhere" onPress={() => signOut(true)} /> : null}
        </Row>
        {u ? <Button small kind="danger" title="Delete account" onPress={() => { setTyped(""); setDeleting(true); }} /> : null}
      </Panel>

      <Panel icon="code" title="This app">
        <Row><Body style={{ flex: 1 }}>Version</Body><Mono selectable>{APP_VERSION}</Mono></Row>
        <Row><Body style={{ flex: 1 }}>Build</Body><Mono selectable>{APP_BUILD}</Mono></Row>
        {APP_COMMIT ? <Row><Body style={{ flex: 1 }}>Code</Body><Mono selectable>{APP_COMMIT}</Mono></Row> : null}
        <Button small kind="secondary" title="Replay onboarding" onPress={() => router.push("/onboarding")} />
      </Panel>

      <Sheet visible={deleting} onClose={() => setDeleting(false)} title="Delete your account">
        <Body>Everything is deleted from the server: items, lists, goals, journal, spends and your Google connection. This can't be undone. Export first if you want a copy.</Body>
        <Field label={`Type “${DELETE_PHRASE}” to confirm`} value={typed} onChangeText={setTyped} autoCapitalize="none" autoCorrect={false} placeholder={DELETE_PHRASE} />
        <Button kind="danger" title="Delete forever" busy={busy === "delete"} disabled={typed.trim().toLowerCase() !== DELETE_PHRASE} onPress={() => void deleteAccount()} />
        <Button kind="ghost" title="Cancel" onPress={() => setDeleting(false)} />
      </Sheet>
    </Screen>
  );
}
