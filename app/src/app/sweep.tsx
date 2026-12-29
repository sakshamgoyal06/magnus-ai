import { router } from "expo-router";
import React, { useRef, useState } from "react";
import { View } from "react-native";
import { CaptureBar, type CaptureBarHandle } from "../components/CaptureBar";
import { CloseRow, NO_WAY_BACK, SLIPPED, UndoBar, useCloseActions } from "../components/CloseRow";
import { ItemRow } from "../components/ItemRow";
import { BackBar, Body, Button, Chip, Few, H1, Muted, Panel, Row, Screen } from "../components/ui";
import { api } from "../lib/api";
import { backLabel, MIND_CLEAR, weekLine } from "../lib/close";
import { useCached } from "../lib/hooks";
import { ymd } from "../lib/logic";
import { useTheme } from "../lib/theme";
import type { Sweep, SweepRecord } from "../lib/types";

/**
 * The Sunday sweep, five minutes: how the week went, what's still open (one tap each), what came in
 * and what's coming back, then "anything else on your mind?" with the mic one tap away, and how
 * clear your mind feels now. Works any day; Sunday is when it's offered.
 */
export default function SundaySweep() {
  const t = useTheme();
  const { data, offline } = useCached<Sweep>("sweep", () => api.sweep(), ["items", "week"]);
  const today = data?.today ?? ymd(new Date());
  const { last, decide, undo, isOpen } = useCloseActions(today);
  const bar = useRef<CaptureBarHandle>(null);
  const [added, setAdded] = useState(0);
  const [saved, setSaved] = useState<SweepRecord | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  const open = (data?.open ?? []).filter(isOpen);
  const done = saved ?? data?.done ?? null;
  const before = (data?.history ?? []).filter((h) => h.week !== done?.week).slice(0, 3);

  async function rate(n: number) {
    setBusy(n);
    setFailed(false);
    try { setSaved(await api.closeSweep({ mindClear: n })); } catch { setFailed(true); } finally { setBusy(null); }
  }

  return (
    <Screen
      header={<BackBar />}
      footer={<CaptureBar ref={bar} placeholder="Anything else on your mind?" onSent={() => setAdded((n) => n + 1)} />}>
      <H1>Sunday sweep</H1>
      <Muted>{data ? weekLine(data.week) : offline ? "Offline. The sweep will load when you're back online." : "Loading your week…"}</Muted>
      {data ? (
        <View accessible accessibilityLabel={`Captured on ${data.week.daysCaptured} of 7 days`} style={{ flexDirection: "row", gap: 4 }}>
          {Array.from({ length: 7 }, (_, i) => (
            <View key={i} style={{ flex: 1, height: 8, borderRadius: 4, backgroundColor: i < data.week.daysCaptured ? t.ink : t.line }} />
          ))}
        </View>
      ) : null}

      <UndoBar last={last} onUndo={() => void undo()} />

      {/* 1. Still open: slipped first, then things with no way back. */}
      {data ? (
        <Panel tone={open.length ? "alert" : "plain"} icon="tray" title="Still open" line={open.length ? "One tap each. Letting go is allowed." : null} right={open.length ? String(open.length) : null}>
          {open.length
            ? <Few items={open} max={4}>{(i) => <CloseRow key={i.id} item={i} choices={i.group === "overdue" ? SLIPPED : NO_WAY_BACK} onDecide={(it, c) => void decide(it, c)} />}</Few>
            : <Body>Nothing slipped, and everything has a time to come back.</Body>}
        </Panel>
      ) : null}

      {/* 2. A glance: what came in that sits further out, and what's coming back this week. */}
      {data?.cameIn.length ? (
        <Panel icon="cards-three" title="Came in this week" right={String(data.cameIn.length)}><Few items={data.cameIn} max={4}>{(i) => <ItemRow key={i.id} item={i} right={<Muted>{backLabel(i.back_on, today, i.back_with) ?? (i.someday ? "Someday" : "")}</Muted>} />}</Few></Panel>
      ) : null}
      {data?.coming.length ? (
        <Panel tone="time" icon="calendar-dots" title="Coming back this week" right={String(data.coming.length)}><Few items={data.coming} max={4}>{(i) => <ItemRow key={i.id} item={i} right={<Muted>{backLabel(i.back_on, today)}</Muted>} />}</Few></Panel>
      ) : null}

      {/* 3. Empty the rest of your head. */}
      {data ? (
        <Panel tone="mind" icon="brain" title="Anything else on your mind?" line="Say it or type it below. Each one gets filed with a time to come back.">
          <Row gap={8}>
            <Button title="Talk" icon="microphone" style={{ flex: 1 }} onPress={() => bar.current?.startVoice()} />
            <Button icon="pencil-simple" title="Type" kind="secondary" style={{ flex: 1 }} onPress={() => bar.current?.focusText()} />
          </Row>
          {added ? <Muted>{added} more off your mind. Keep going, or rate below.</Muted> : null}
        </Panel>
      ) : null}

      {/* 4. How clear is it now? One tap, kept for the trend. */}
      {data ? (
        <Panel icon="wind" title="How clear is your mind?">
          <Row gap={6} style={{ flexWrap: "wrap" }}>
            {MIND_CLEAR.map((m) => (
              <Chip key={m.n} label={busy === m.n ? "…" : `${m.n} ${m.label}`} selected={done?.mindClear === m.n} onPress={() => void rate(m.n)} />
            ))}
          </Row>
          {failed ? <Muted>Couldn't save that. Try again when you're online.</Muted> : null}
          {done ? <Muted>{done.mindClear >= 4 ? "Good. See you next Sunday." : "Thanks. Anything still nagging, say it above and it's held."}</Muted> : null}
          {before.length ? <Muted>Last weeks: {before.map((h) => h.mindClear).join(" · ")}</Muted> : null}
        </Panel>
      ) : null}

      <Row gap={8}>
        <Button small kind="ghost" title="Everything on my mind" onPress={() => router.push("/mind")} />
        <Button small kind="ghost" title="This week's money" onPress={() => router.push("/spends")} />
      </Row>
      {done ? <Button title="Done" onPress={() => router.back()} /> : null}
    </Screen>
  );
}
