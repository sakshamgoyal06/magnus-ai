import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Body, Button, Chip, H3, Label, Muted, Row } from "../components/ui";
import { markDone } from "../lib/actions";
import { api, isOffline } from "../lib/api";
import { getKv, setKv } from "../lib/db";
import { useTheme } from "../lib/theme";
import type { JoyList, JoyMood, JoyPick, JoyPicks, YouTubeMix } from "../lib/types";

const MOODS: [JoyMood, string][] = [["low", "Low"], ["calm", "Calm"], ["happy", "Happy"], ["focused", "Focused"], ["energetic", "Energetic"], ["tired", "Tired"]];
const TIMES: (number | null)[] = [15, 30, 60, 120, null];
const timeLabel = (m: number | null) => (m == null ? "All evening" : m < 60 ? `${m} min` : `${m / 60}h`);

function errorText(e: unknown): string {
  if (isOffline(e)) return "You're offline. Try again when you're back.";
  return e instanceof Error ? e.message : "Something went wrong.";
}

/** "Something for the tank": up to three things from Watch and Songs that fit the mood and the time. */
export default function Joy() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { free, list } = useLocalSearchParams<{ free?: string; list?: string }>();
  const initial = free ? Math.min(Number(free) || 60, 240) : 60;
  const only: JoyList[] | undefined = list === "watch" || list === "songs" ? [list] : undefined;
  const [minutes, setMinutes] = useState<number | null>(initial >= 240 ? null : initial);
  const [mood, setMood] = useState<JoyMood | null>(null);
  const [company, setCompany] = useState<"alone" | "with_people" | null>(null);
  const [skip, setSkip] = useState<string[]>([]);
  const [data, setData] = useState<JoyPicks | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [mix, setMix] = useState<YouTubeMix | null>(null);
  const [mixBusy, setMixBusy] = useState(false);
  const [mixError, setMixError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setData(undefined); setError(null);
    api.joyPicks({ minutesFree: minutes, mood: mood ?? undefined, company: company ?? undefined, lists: only, skip })
      .then((r) => { if (!live) return; setData(r); setKv("joy.last", r); })
      .catch((e) => { if (!live) return; setError(errorText(e)); setData(isOffline(e) ? getKv<JoyPicks>("joy.last") : null); });
    return () => { live = false; };
  }, [minutes, mood, company, skip, list]);

  useEffect(() => { setMix(null); setMixError(null); }, [mood]);

  async function makeMix() {
    if (!mood) return;
    setMixBusy(true); setMixError(null);
    try { setMix(await api.youtubeMix({ mood, minutes: minutes ?? undefined })); }
    catch (e) { setMixError(errorText(e)); }
    finally { setMixBusy(false); }
  }

  const picks = data?.picks ?? [];

  return (
    <View style={{ flex: 1, justifyContent: "flex-end" }}>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.35)" }} onPress={() => router.back()} accessibilityLabel="Close" />
      <View style={{ backgroundColor: t.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: "88%" }}>
        <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 20, gap: 14 }}>
          <Label>Something for the tank</Label>
          <Muted>How are you feeling?</Muted>
          <Row style={{ flexWrap: "wrap" }}>
            {MOODS.map(([k, l]) => <Chip key={k} label={l} selected={mood === k} onPress={() => setMood(mood === k ? null : k)} />)}
          </Row>
          <Muted>How long have you got?</Muted>
          <Row style={{ flexWrap: "wrap" }}>
            {TIMES.map((m) => <Chip key={String(m)} label={timeLabel(m)} selected={minutes === m} onPress={() => setMinutes(m)} />)}
          </Row>
          <Row>
            {([["alone", "Alone"], ["with_people", "With people"]] as const).map(([k, l]) => (
              <Chip key={k} label={l} selected={company === k} onPress={() => setCompany(company === k ? null : k)} />
            ))}
          </Row>

          {data === undefined ? <ActivityIndicator style={{ paddingVertical: 32 }} /> : picks.length ? (
            picks.map((p) => (
              <PickCard key={p.item.id} pick={p}
                onNotNow={() => setSkip((s) => [...s, p.item.id])}
                onDone={() => { void markDone(p.item); setSkip((s) => [...s, p.item.id]); }} />
            ))
          ) : !error ? (
            <Body>Nothing on Watch or Songs fits right now. Add a few things, or just rest. Rest counts.</Body>
          ) : null}
          {error ? <Muted>{error}{data ? " · these were the last picks" : ""}</Muted> : null}

          {mood ? (
            mix ? (
              <View style={{ gap: 8 }}>
                <Body>Made “{mix.title}” with {mix.items.length} song{mix.items.length === 1 ? "" : "s"}{mix.missed.length ? ` · couldn't find ${mix.missed.length}` : ""}.</Body>
                <Button title="Open in YouTube Music" onPress={() => void Linking.openURL(mix.musicUrl)} />
              </View>
            ) : (
              <Button kind="secondary" title="Make a playlist for this mood" busy={mixBusy} onPress={() => void makeMix()} />
            )
          ) : <Muted>Pick a mood to make a playlist for it.</Muted>}
          {mixError ? <Muted>{mixError}</Muted> : null}
        </ScrollView>
      </View>
    </View>
  );
}

function PickCard({ pick, onNotNow, onDone }: { pick: JoyPick; onNotNow: () => void; onDone: () => void }) {
  const t = useTheme();
  const color = pick.item.pillar ? t.pillar[pick.item.pillar] : t.ink;
  return (
    <View style={{ gap: 6, borderLeftWidth: 3, borderLeftColor: color, paddingLeft: 14, paddingVertical: 4 }}>
      <Pressable onPress={() => router.push(`/item/${pick.item.id}`)}><H3>{pick.item.title}</H3></Pressable>
      <Body style={{ color: t.muted }}>{pick.why}{pick.minutes ? ` · about ${pick.minutes} min` : ""}</Body>
      <Row gap={8}>
        <Button small title={pick.app === "ytmusic" ? "Play in YT Music" : "Play on YouTube"} onPress={() => void Linking.openURL(pick.playUrl)} />
        <Button small kind="secondary" title="Not now" onPress={onNotNow} />
        <Button small kind="ghost" title="Done" onPress={onDone} />
      </Row>
    </View>
  );
}
