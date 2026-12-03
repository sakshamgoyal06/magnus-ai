import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { itemSubtitle } from "../components/ItemRow";
import { Body, Button, Chip, H1, Label, Muted, PillarDot, Row } from "../components/ui";
import { markDone, startItem } from "../lib/actions";
import { api, isOffline } from "../lib/api";
import { getKv, setKv } from "../lib/db";
import { PILLAR_LABEL, useTheme } from "../lib/theme";
import type { Today, WhatNowPick } from "../lib/types";
import { updateTodayWidget } from "../widgets/update";

/** One answer, not a list. "Not now" twice and it gets lighter. */
export default function WhatNow() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { free } = useLocalSearchParams<{ free?: string }>();
  const initial = free ? Math.min(Number(free) || 60, 240) : 60;
  const [minutes, setMinutes] = useState<number | null>(initial >= 240 ? null : initial);
  const [notNow, setNotNow] = useState<string[]>([]);
  const [pick, setPick] = useState<WhatNowPick | null | undefined>(undefined);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let live = true;
    setPick(undefined);
    api.whatNow({ minutesFree: minutes, notNow }).then((r) => {
      if (!live) return;
      setPick(r.pick); setOffline(false);
      setKv("whatNow.last", r.pick);
      void updateTodayWidget(getKv<Today>("today"), r.pick);
    }).catch((e) => { if (live) { setOffline(isOffline(e)); setPick(getKv<WhatNowPick>("whatNow.last")); } });
    return () => { live = false; };
  }, [minutes, notNow]);

  const item = pick?.item;
  const color = item?.pillar ? t.pillar[item.pillar] : t.ink;

  return (
    <View style={{ flex: 1, justifyContent: "flex-end" }}>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.35)" }} onPress={() => router.back()} accessibilityLabel="Close" />
      <View style={{ backgroundColor: t.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: insets.bottom + 20, gap: 14 }}>
        <Label>What now?</Label>
        <Row style={{ flexWrap: "wrap" }}>
          {[15, 30, 60, 120, null].map((m) => <Chip key={String(m)} label={m == null ? "All evening" : m < 60 ? `${m} min` : `${m / 60}h`} selected={minutes === m} onPress={() => setMinutes(m)} />)}
        </Row>
        {pick === undefined ? <ActivityIndicator style={{ paddingVertical: 32 }} /> : item ? (
          <View style={{ gap: 8, borderLeftWidth: 3, borderLeftColor: color, paddingLeft: 14, paddingVertical: 4 }}>
            <Row><PillarDot pillar={item.pillar} />{item.pillar ? <Label>{PILLAR_LABEL[item.pillar]}{pick!.kind === "joy" ? " · for the tank" : ""}</Label> : null}</Row>
            <H1>{item.title}</H1>
            <Body style={{ color: t.muted }}>Because {pick!.why}{pick!.minutes ? ` · about ${pick!.minutes} min` : ""}</Body>
            {itemSubtitle(item) ? <Muted>{itemSubtitle(item)}</Muted> : null}
            {pick!.lighter ? <Muted>Keeping it light.</Muted> : null}
          </View>
        ) : (
          <Body>Nothing open fits right now. Rest counts. Or add something to Watch.</Body>
        )}
        {offline ? <Muted>Offline · this was the last suggestion</Muted> : null}
        {item ? (
          <>
            <Button title="Do it · start Pomodoro" onPress={() => { void startItem(item.id); router.replace({ pathname: "/focus", params: { itemId: item.id } }); }} />
            <Row gap={8}>
              <Button title="Not now" kind="secondary" style={{ flex: 1 }} onPress={() => setNotNow([...notNow, item.id])} />
              <Button title="Already done" kind="ghost" style={{ flex: 1 }} onPress={() => { void markDone(item); setNotNow([...notNow, item.id]); }} />
            </Row>
          </>
        ) : null}
        <Pressable onPress={() => router.replace({ pathname: "/joy", params: { free: String(minutes ?? 240) } })} accessibilityRole="link" hitSlop={8}>
          <Muted style={{ textAlign: "center", textDecorationLine: "underline" }}>Something for the tank</Muted>
        </Pressable>
      </View>
    </View>
  );
}
