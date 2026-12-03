import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, Share, View } from "react-native";
import { Body, Button, Card, Field, H1, H2, Label, Muted, Pill, Row, Screen } from "../components/ui";
import { admin, cachedUser, type AdminUser } from "../lib/auth";
import { useTheme } from "../lib/theme";

/** For admins only: who's signed up, invite codes, and turning an account off or back on. */
export default function Admin() {
  const t = useTheme();
  const me = cachedUser();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [uses, setUses] = useState("1");
  const [note, setNote] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try { setUsers((await admin.users()).users); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function invite() {
    setBusy("invite");
    try { setCode((await admin.invite(Math.max(1, parseInt(uses, 10) || 1), note.trim())).code); setNote(""); }
    catch (e) { Alert.alert("Couldn't make an invite", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  }

  function toggle(u: AdminUser) {
    const off = u.status !== "disabled";
    Alert.alert(off ? `Turn off ${u.email}?` : `Turn ${u.email} back on?`,
      off ? "They're signed out everywhere and can't sign in until you turn the account back on. Their data is kept." : "They can sign in again.", [
      { text: "Cancel" },
      { text: off ? "Turn off" : "Turn on", style: off ? "destructive" : "default", onPress: () => void (async () => {
        setBusy(u.id);
        try { await (off ? admin.disable(u.id) : admin.enable(u.id)); await load(); }
        catch (e) { Alert.alert("Couldn't change it", e instanceof Error ? e.message : String(e)); }
        finally { setBusy(null); }
      })() },
    ]);
  }

  const usage = (u: AdminUser) => typeof u.usageToday === "number" ? `${u.usageToday} today`
    : u.usageToday ? Object.entries(u.usageToday).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(" · ") || "nothing today" : "nothing today";
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "never");

  return (
    <Screen
      header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12}><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
    >
      <H1>Admin</H1>
      {me && me.role !== "admin" ? <Card><Body>This screen is for admins.</Body></Card> : null}

      <H2>Invite someone</H2>
      <Card>
        <Row gap={8}>
          <View style={{ width: 90 }}><Field label="Uses" value={uses} onChangeText={setUses} keyboardType="number-pad" maxLength={4} /></View>
          <View style={{ flex: 1 }}><Field label="Note (who it's for)" value={note} onChangeText={setNote} placeholder="e.g. Riya" /></View>
        </Row>
        <Button small title="Make invite code" busy={busy === "invite"} onPress={() => void invite()} />
        {code ? (
          <Row>
            <Body style={{ flex: 1, fontSize: 22 }} selectable>{code}</Body>
            <Button small kind="secondary" title="Share" onPress={() => void Share.share({ message: `Join me on LifeOS. Open the app, tap “Have an invite code?” and enter ${code}` })} />
          </Row>
        ) : null}
      </Card>

      <H2>Users{users ? ` · ${users.length}` : ""}</H2>
      {err ? <Card><Body>{err}</Body></Card> : null}
      {users?.map((u) => (
        <Card key={u.id}>
          <Row>
            <View style={{ flex: 1, gap: 2 }}>
              <Body>{u.name || u.email}</Body>
              <Muted>{u.email}</Muted>
            </View>
            {u.role === "admin" ? <Pill text="admin" /> : null}
            {u.status !== "active" ? <Pill text={u.status} color={t.critical} /> : null}
          </Row>
          <Muted>Joined {when(u.createdAt)} · last seen {when(u.lastSeenAt)} · {usage(u)}</Muted>
          {u.id !== me?.id ? (
            <Button small kind={u.status === "disabled" ? "secondary" : "ghost"} title={u.status === "disabled" ? "Turn back on" : "Turn off"} busy={busy === u.id} onPress={() => toggle(u)} />
          ) : <Label>You</Label>}
        </Card>
      ))}
      {users && !users.length ? <Muted>No one has signed up yet.</Muted> : null}
    </Screen>
  );
}
