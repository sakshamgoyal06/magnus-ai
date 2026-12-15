import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { itemSubtitle } from "../components/ItemRow";
import { Body, Button, Chip, H1, Label, Muted, PillarDot, Row } from "../components/ui";
import { markDone, startItem } from "../lib/actions";
import { api, isOffline } from "../lib/api";
import { getKv } from "../lib/db";
import { readSignals } from "../lib/situation";
import { PILLAR_LABEL, useTheme } from "../lib/theme";
import type { WhatNowFact, WhatNowOverrides, WhatNowPick, WhatNowResult, WhatNowSignals } from "../lib/types";
import { rememberPick, updateTodayWidget } from "../widgets/update";

type Flip = { key: WhatNowFact["key"]; from: string | number | null; to: string | number | null };

/**
 * One answer, not a list, and no question first. Free time comes from the calendar, place and battery
 * from the phone, energy from the health score and the time of day. Each assumption shows as a fact;
 * if one is wrong, tap it and it changes (a correction, not a choice), and the pick follows.
 * Not now twice and it gets lighter. Every tap teaches the next pick.
 */
export default function WhatNow() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { free } = useLocalSearchParams<{ free?: string }>();
  const minutesFree = free ? (Number(free) >= 240 ? null : Math.max(0, Number(free) || 60)) : 60;
  const [notNow, setNotNow] = useState<string[]>([]);
  const [overrides, setOverrides] = useState<WhatNowOverrides>({});
  const [flip, setFlip] = useState<Flip | null>(null);
  const [res, setRes] = useState<WhatNowResult | null | undefined>(undefined);
  const [offline, setOffline] = useState(false);
  const signals = useRef<WhatNowSignals | null>(null);
  const logId = useRef<string | null>(null);
  const acted = useRef(new Set<string>());

  // Leaving the sheet without a tap is a (weak) answer too.
  useEffect(() => () => { const id = logId.current; if (id && !acted.current.has(id)) void api.whatNowAct(id, "closed").catch(() => {}); }, []);

  useEffect(() => {
    let live = true;
    setRes(undefined);
    (async () => {
      signals.current ??= await readSignals().catch(() => ({}));
      const prev = logId.current;
      // The pick being replaced by a Not now / Already done / a tapped fact was answered already.
      if (prev) acted.current.add(prev);
      try {
        const r = await api.whatNow({
          minutesFree, notNow, signals: signals.current ?? undefined, overrides,
          replaces: flip ? prev : null, flips: flip ? [flip] : undefined,
        });
        if (!live) return;
        logId.current = r.logId ?? null;
        setRes(r); setOffline(false);
        rememberPick(r.pick, r.logId ?? null, r.firstStep ?? null);
        void updateTodayWidget();
      } catch (e) {
        if (!live) return;
        setOffline(isOffline(e));
        const last = getKv<WhatNowPick>("whatNow.last");
        setRes(last ? { pick: last } : null);
      }
    })();
    return () => { live = false; };
  }, [notNow, overrides]);

  const pick = res?.pick ?? null;
  const item = pick?.item;
  const color = item?.pillar ? t.pillar[item.pillar] : t.ink;
  const firstStep = res?.firstStep ?? pick?.firstStep ?? null;
  const act = (a: "do" | "not_now" | "done") => {
    const id = logId.current;
    if (id) { acted.current.add(id); void api.whatNowAct(id, a).catch(() => {}); }
  };

  function tapFact(f: WhatNowFact) {
    if (f.next == null && f.key !== "company") return;
    const next: WhatNowOverrides = { ...overrides };
    if (f.key === "energy") next.energy = f.next as WhatNowOverrides["energy"];
    if (f.key === "place") next.place = String(f.next);
    if (f.key === "free") next.minutesFree = Number(f.next);
    if (f.key === "company") next.alone = true;
    setFlip({ key: f.key, from: f.value, to: f.key === "company" ? null : f.next });
    setOverrides(next);
  }

  return (
    <View style={{ flex: 1, justifyContent: "flex-end" }}>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.35)" }} onPress={() => router.back()} accessibilityLabel="Close" />
      <View style={{ backgroundColor: t.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: insets.bottom + 20, gap: 14 }}>
        <Label>What now?</Label>
        {res === undefined ? <ActivityIndicator style={{ paddingVertical: 32 }} /> : item ? (
          <View style={{ gap: 8, borderLeftWidth: 3, borderLeftColor: color, paddingLeft: 14, paddingVertical: 4 }}>
            <Row><PillarDot pillar={item.pillar} />{item.pillar ? <Label>{PILLAR_LABEL[item.pillar]}{pick!.kind === "joy" ? " · for the tank" : ""}</Label> : null}</Row>
            {firstStep ? (
              <>
                <Muted>{item.title} · start with</Muted>
                <H1>{firstStep}</H1>
              </>
            ) : <H1>{item.title}</H1>}
            <Body style={{ color: t.muted }}>{whyLine(pick!, res?.why)}{pick!.minutes ? ` · about ${pick!.minutes} min` : ""}</Body>
            {itemSubtitle(item) ? <Muted>{itemSubtitle(item)}</Muted> : null}
            {pick!.lighter ? <Muted>Keeping it light.</Muted> : null}
          </View>
        ) : (
          <Body>Nothing open fits right now. Rest counts. Or add something to Watch.</Body>
        )}
        {res?.facts?.length ? (
          <View style={{ gap: 6 }}>
            <Row style={{ flexWrap: "wrap" }}>
              {res.facts.map((f) => (
                <Chip key={f.key} label={f.label} onPress={f.next != null || f.key === "company" ? () => tapFact(f) : undefined} />
              ))}
            </Row>
            <Muted>What I'm going on. Tap one if it's wrong.</Muted>
          </View>
        ) : null}
        {offline ? <Muted>Offline · this was the last suggestion</Muted> : null}
        {item ? (
          <>
            <Button title="Do it · start Pomodoro" onPress={() => { act("do"); void startItem(item.id); router.replace({ pathname: "/focus", params: { itemId: item.id } }); }} />
            <Row gap={8}>
              <Button title="Not now" kind="secondary" style={{ flex: 1 }} onPress={() => { act("not_now"); setFlip(null); setNotNow([...notNow, item.id]); }} />
              <Button title="Already done" kind="ghost" style={{ flex: 1 }} onPress={() => { act("done"); void markDone(item); setFlip(null); setNotNow([...notNow, item.id]); }} />
            </Row>
          </>
        ) : null}
        <Pressable onPress={() => router.replace({ pathname: "/joy", params: { free: String(overrides.minutesFree ?? minutesFree ?? 240) } })} accessibilityRole="link" hitSlop={8}>
          <Muted style={{ textAlign: "center", textDecorationLine: "underline" }}>Something for the tank</Muted>
        </Pressable>
      </View>
    </View>
  );
}

/** Haiku's line when there is one ("You're home with 40 minutes..."); else the code's reasons. */
function whyLine(pick: WhatNowPick, written: string | null | undefined): string {
  const line = written ?? pick.why;
  if (!line) return "Next on your list";
  // The code's reasons are a fragment ("due today, moves your focus goal"); a written line is a sentence.
  return /[.!?]$/.test(line.trim()) ? line.trim() : `Because ${line}`;
}
