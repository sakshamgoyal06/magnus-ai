import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, Switch, View } from "react-native";
import { Body, Button, Card, H1, H2, Muted, Row, Screen } from "../components/ui";
import { api } from "../lib/api";
import { getKv, setKv } from "../lib/db";
import { forgetPlaceSamples, setSignalSettings, signalSettings, type SignalSettings } from "../lib/situation";
import { useTheme } from "../lib/theme";
import type { WhatNowProfile } from "../lib/types";

/**
 * What LifeOS knows about me: what What now has learned from your taps (in plain words, refreshed on
 * Sundays), the signals it reads from the phone, and a way to forget it all.
 */
export default function Knows() {
  const t = useTheme();
  const [p, setP] = useState<WhatNowProfile | null>(getKv<WhatNowProfile>("whatnow.profile"));
  const [sig, setSig] = useState<SignalSettings>(signalSettings());

  useEffect(() => {
    api.whatNowProfile().then((r) => { setKv("whatnow.profile", r); setP(r); }).catch(() => {});
  }, []);

  const toggle = (k: keyof SignalSettings) => (v: boolean) => { const next = { ...sig, [k]: v }; setSig(next); setSignalSettings(next); };

  function forget() {
    Alert.alert("Forget What now's history?", "Every pick, tap and the weekly summary are deleted, and the places learned on this phone. It starts learning again from zero.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Forget", style: "destructive", onPress: async () => {
          await api.forgetWhatNow().catch(() => {});
          forgetPlaceSamples();
          setKv("whatnow.profile", null);
          setP({ summary: [], updatedAt: null, stats: { shown: 0, taken: 0, skipped: 0, finished: 0, flips: 0 }, leanings: [] });
        },
      },
    ]);
  }

  return (
    <Screen header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}>
      <H1>What LifeOS knows about me</H1>
      <Muted>What now never asks you anything. It learns from what you start, skip and finish, and from the facts you correct.</Muted>

      <H2>What your taps show</H2>
      <Card>
        {p?.summary.length ? p.summary.map((line, i) => <Body key={i}>{line}</Body>)
          : <Body>Still learning. After a week of using What now, a short summary shows up here on Sunday evening.</Body>}
        {p?.updatedAt ? <Muted>Updated {new Date(p.updatedAt).toLocaleDateString()}</Muted> : null}
      </Card>

      {p?.leanings.length ? (
        <>
          <H2>Leanings so far</H2>
          <Card>
            {p.leanings.map((l, i) => (
              <Row key={i}><Feather name={l.likes ? "thumbs-up" : "thumbs-down"} size={14} color={t.muted} /><Body style={{ flex: 1 }}>{l.text}</Body></Row>
            ))}
          </Card>
        </>
      ) : null}

      {p ? (
        <Muted>Last 90 days: {p.stats.shown} picks shown, {p.stats.taken} started, {p.stats.skipped} Not now, {p.stats.finished} Pomodoros finished, {p.stats.flips} facts corrected.</Muted>
      ) : null}

      <H2>What it reads from your phone</H2>
      <Card>
        <Row style={{ justifyContent: "space-between" }}>
          <View style={{ flex: 1 }}>
            <Body>Where you are</Body>
            <Muted>Only "home", "work" or "out" leaves the phone, never where. Home and work are learned from where you open What now.</Muted>
          </View>
          <Switch value={sig.place} onValueChange={toggle("place")} />
        </Row>
        <Row style={{ justifyContent: "space-between" }}>
          <View style={{ flex: 1 }}>
            <Body>Battery</Body>
            <Muted>Low battery means shorter phone tasks.</Muted>
          </View>
          <Switch value={sig.battery} onValueChange={toggle("battery")} />
        </Row>
        <Muted>Also used, already in LifeOS: your calendar (free time), health score and tough-day mode (energy), today's plans (who you're with), and your lists and goals.</Muted>
      </Card>

      <Button kind="danger" title="Forget What now's history" onPress={forget} />
    </Screen>
  );
}
