import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { IconName } from "../components/Icon";
import { BackBar, H1, Muted, NavRow, Panel, Row, Screen } from "../components/ui";
import { getConnection } from "../lib/api";
import { account, cachedUser, type Me } from "../lib/auth";
import { useTopic } from "../lib/bus";
import { font, useTheme, type Tone } from "../lib/theme";

type Href = "/about" | "/goals" | "/people" | "/spends" | "/places" | "/settings" | "/lessons" | "/knows" | "/routines" | "/modes" | "/account" | "/admin";

/** Everything about you that isn't today, in the four groups you'd look for it under. */
const MENU: { title: string; icon: IconName; tone: Tone; rows: [IconName, string, Href][] }[] = [
  { title: "Your life", icon: "target", tone: "time", rows: [
    ["target", "Goals and season", "/goals"],
    ["repeat", "Routines and your week", "/routines"],
    ["suitcase-rolling", "Modes: vacation, sick and more", "/modes"],
  ] },
  { title: "Kept for you", icon: "hand-heart", tone: "wealth", rows: [
    ["wallet", "Money", "/spends"],
    ["users", "People", "/people"],
    ["map-pin", "Places", "/places"],
  ] },
  { title: "What Magnus knows", icon: "magnus", tone: "mind", rows: [
    ["identification-card", "About you", "/about"],
    ["folder", "Where your things go", "/lessons"],
    ["compass", "How What now picks for you", "/knows"],
  ] },
  { title: "App", icon: "gear", tone: "plain", rows: [
    ["gear", "Settings and connections", "/settings"],
    ["user", "Account, voice and your data", "/account"],
  ] },
];

/** You: who you are and the way to everything that isn't today. */
export default function Profile() {
  const t = useTheme();
  useTopic("account");
  const [user, setUser] = useState<Me["user"] | null>(() => cachedUser());
  useEffect(() => { void account.me().then((m) => setUser(m.user)).catch(() => {}); }, []);
  const initial = (user?.name || user?.email || "Me").trim().charAt(0).toUpperCase();

  return (
    <Screen header={<BackBar />}>
      <Row gap={14}>
        <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: t.raised, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ fontFamily: font.headingBold, fontSize: 24, lineHeight: 32, color: t.ink }}>{initial}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <H1 numberOfLines={1}>{user?.name || "Profile"}</H1>
          <Muted numberOfLines={1}>{user?.email ?? (getConnection() ? "Owner connection, no Google account" : "Not signed in")}</Muted>
        </View>
      </Row>

      {MENU.map((g) => (
        <Panel key={g.title} tone={g.tone} icon={g.icon} title={g.title}>
          <View>
            {g.rows.map(([icon, label, href]) => <NavRow key={href} tone={g.tone} icon={icon} label={label} onPress={() => router.push(href)} />)}
            {g.title === "App" && user?.role === "admin" ? <NavRow icon="shield-check" label="Users and invites" onPress={() => router.push("/admin")} /> : null}
          </View>
        </Panel>
      ))}
    </Screen>
  );
}
