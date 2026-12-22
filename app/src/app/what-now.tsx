import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "../components/Icon";
import { itemIcon, itemSubtitle } from "../components/ItemRow";
import { Button, Chip, Empty, H2, Muted, Row } from "../components/ui";
import { markDone, startItem } from "../lib/actions";
import { api, isOffline } from "../lib/api";
import { getKv } from "../lib/db";
import { readSignals } from "../lib/situation";
import { font, PILLAR_LABEL, tabular, useTheme } from "../lib/theme";
import type { WhatNowFact, WhatNowOverrides, WhatNowPick, WhatNowResult, WhatNowSignals } from "../lib/types";
import { rememberPick, updateTodayWidget } from "../widgets/update";

/** What each assumption is about, so the row reads at a glance. */
const FACT_ICON: Partial<Record<WhatNowFact["key"], IconName>> = { free: "hourglass-medium", energy: "lightning", place: "map-pin", company: "users" };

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
  const bg = item?.pillar ? t.dye[item.pillar] : t.action;
  const fg = item?.pillar ? t.onDye : t.actionInk;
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
      <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={() => router.back()} accessibilityLabel="Close" />
      <View style={{ backgroundColor: t.bg, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: insets.bottom + 20, gap: 14 }}>
        <Row gap={10}><Icon name="compass" size={24} /><H2>What now?</H2></Row>
        {res === undefined ? <ActivityIndicator color={t.muted} style={{ paddingVertical: 48 }} /> : item ? (
          <View style={{ backgroundColor: bg, borderRadius: 24, padding: 18, overflow: "hidden" }}>
            <Row gap={8}>
              <Icon name={item.pillar ?? itemIcon(item)} size={22} color={fg} />
              <Text style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 15, color: fg }}>{[item.pillar ? PILLAR_LABEL[item.pillar] : null, pick!.kind === "joy" ? "for the tank" : null].filter(Boolean).join(", ") || "Next"}</Text>
              {pick!.minutes ? <Row gap={5}><Icon name="timer" size={17} color={fg} /><Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: fg, ...tabular }}>{pick!.minutes} min</Text></Row> : null}
            </Row>
            {firstStep ? <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 21, color: fg, marginTop: 16 }}>{item.title}. Start with</Text> : null}
            <Text style={{ fontFamily: font.headingBold, fontSize: 27, lineHeight: 34, letterSpacing: -0.5, color: fg, marginTop: firstStep ? 2 : 16 }}>{firstStep ?? item.title}</Text>
            <Text style={{ fontFamily: font.bodyMedium, fontSize: 16, lineHeight: 23, color: fg, marginTop: 8 }}>{whyLine(pick!, res?.why)}{pick!.lighter ? " Keeping it light." : ""}</Text>
            {itemSubtitle(item) ? <Text style={{ fontFamily: font.bodyMedium, fontSize: 14, lineHeight: 20, color: fg, marginTop: 4 }}>{itemSubtitle(item)}</Text> : null}
          </View>
        ) : (
          <Empty icon="joy" title="Nothing open fits right now" line="Rest counts. Or add something to Watch." />
        )}
        {res?.facts?.length ? (
          <View style={{ gap: 6 }}>
            <Row style={{ flexWrap: "wrap" }}>
              {res.facts.map((f) => (
                <Chip key={f.key} icon={FACT_ICON[f.key]} label={f.label} onPress={f.next != null || f.key === "company" ? () => tapFact(f) : undefined} />
              ))}
            </Row>
            <Muted>What I'm going on. Tap one if it's wrong.</Muted>
          </View>
        ) : null}
        {offline ? <Muted>Offline · this was the last suggestion</Muted> : null}
        {item ? (
          <>
            <Button icon="timer" title="Do it, start 25 minutes" onPress={() => { act("do"); void startItem(item.id); router.replace({ pathname: "/focus", params: { itemId: item.id } }); }} />
            <Row gap={8}>
              <Button title="Not now" kind="secondary" style={{ flex: 1 }} onPress={() => { act("not_now"); setFlip(null); setNotNow([...notNow, item.id]); }} />
              <Button title="Already done" kind="secondary" icon="check" style={{ flex: 1 }} onPress={() => { act("done"); void markDone(item); setFlip(null); setNotNow([...notNow, item.id]); }} />
            </Row>
          </>
        ) : null}
        <Button small kind="ghost" icon="joy" title="Something for the tank" style={{ alignSelf: "center" }}
          onPress={() => router.replace({ pathname: "/joy", params: { free: String(overrides.minutesFree ?? minutesFree ?? 240) } })} />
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
