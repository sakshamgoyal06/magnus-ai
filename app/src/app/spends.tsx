import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { LinkText, LogSpendSheet, SpendRow, logOutcomeText } from "../components/SpendBits";
import { Big, Body, Button, Card, H1, H3, Label, Muted, Row, Screen } from "../components/ui";
import { askGoogle, cachedGoogle, googleStatus } from "../lib/google";
import { useCached } from "../lib/hooks";
import { monthLabel, rupees, shiftMonth } from "../lib/money";
import { checkGmail, followSync, runningSync, syncLabel, undoLog } from "../lib/spendUndo";
import { CATEGORY_META, ago, spendsApi, type ActivityRow, type MoneySummary, type SyncJob, type SpendCategory, type SpendMonth } from "../lib/spends";
import { font, useTheme } from "../lib/theme";

const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** Money: one number to watch (spent vs your usual), what it takes to exist each month, and a few words from Magnus. */
export default function Money() {
  const t = useTheme();
  const gold = t.pillar.wealth;
  const sum = useCached<MoneySummary>("money.summary", () => spendsApi.summary(), ["spends"]);
  const recent = useCached<{ spends: ActivityRow[] }>("money.recent", () => spendsApi.activity("all"), ["spends"]);
  const [month, setMonth] = useState(thisMonth());
  const mon = useCached<SpendMonth>(`spends.${month}`, () => spendsApi.month(month), ["spends"]);
  const [logging, setLogging] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState<{ text: string; undo?: () => Promise<unknown>; open?: string } | null>(null);
  const [gmailOn, setGmailOn] = useState(cachedGoogle()?.features.gmail ?? false);
  useEffect(() => { googleStatus().then((g) => setGmailOn(g.features.gmail)).catch(() => undefined); }, []);
  const s = sum.data;

  const [progress, setProgress] = useState<string | null>(null);
  // A check started earlier keeps running on the server: pick it up when you come back.
  useEffect(() => { void runningSync().then((j) => { if (j) void sync(j); }); }, []);

  async function sync(resume?: SyncJob) {
    setSyncing(true);
    try {
      const r = resume ? await followSync((j) => setProgress(syncLabel(j)), resume) : await checkGmail((j) => setProgress(syncLabel(j)));
      if (!r) return;
      setGmailOn(true);
      const bits = [r.added ? `${r.added} new` : null, r.merged ? `${r.merged} matched to what you told me` : null, r.refunds ? `${r.refunds} refund${r.refunds > 1 ? "s" : ""}` : null].filter(Boolean);
      setNote({ text: bits.length ? `From Gmail: ${bits.join(", ")}.` : "Up to date. No new bank emails." });
    } catch (e) {
      Alert.alert("Couldn't check Gmail", e instanceof Error ? e.message : String(e));
    } finally { setSyncing(false); setProgress(null); }
  }

  const maxCat = Math.max(1, ...(mon.data?.byCategory ?? []).map((c) => c.amount));
  const scale = Math.max(1, s?.spent ?? 0, s?.usual ?? 0);
  const paceColor = s?.pace === "over" ? t.critical : s?.pace === "under" ? t.pillar.health : gold;

  return (
    <Screen
      header={
        <Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
          <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
          <Row gap={8}>
            <Button small kind="secondary" title="Activity" onPress={() => router.push("/activity")} />
            <Button small title="+ Log" onPress={() => setLogging(true)} />
          </Row>
        </Row>
      }
      refreshControl={<RefreshControl refreshing={sum.loading} onRefresh={() => { void sum.refresh(); void recent.refresh(); void mon.refresh(); }} />}
    >
      <H1>Money</H1>

      {note ? (
        <Card edge={gold}>
          <Body>{note.text}</Body>
          <Row gap={16}>
            {note.open ? <LinkText label="Edit" onPress={() => router.push(`/spend/${note.open}`)} /> : null}
            {note.undo ? <LinkText label="Undo" onPress={() => { const u = note.undo!; setNote(null); void u().catch((e) => Alert.alert("Undo failed", String(e))); }} /> : null}
            <LinkText label="Dismiss" onPress={() => setNote(null)} />
          </Row>
        </Card>
      ) : null}

      <Card edge={gold}>
        <Label>Spent in {monthLabel(s?.month ?? thisMonth()).split(" ")[0]}</Label>
        <Big color={gold}>{rupees(s?.spent ?? 0)}</Big>
        {s?.usual ? (
          <>
            <View style={{ height: 8, borderRadius: 4, backgroundColor: t.sunk, marginTop: 4 }}>
              <View style={{ width: `${Math.min(1, s.spent / scale) * 100}%`, height: 8, borderRadius: 4, backgroundColor: paceColor }} />
              {s.paceMark ? <View style={{ position: "absolute", left: `${Math.min(1, (s.paceMark * s.usual) / scale) * 100}%`, top: -3, width: 2, height: 14, backgroundColor: t.ink }} /> : null}
            </View>
            <Muted>
              {s.pace === "over" ? "Ahead of your usual pace. " : s.pace === "under" ? "Below your usual pace. " : "About your usual pace. "}
              Usual by today {rupees(Math.round((s.paceMark ?? 0) * s.usual))} · day {s.day} of {s.days}
            </Muted>
            {s.safeThisWeek != null ? <Body>Safe to spend this week: <Text style={{ fontFamily: font.mono, color: t.ink }}>{rupees(s.safeThisWeek)}</Text></Body> : null}
          </>
        ) : <Muted>Once there's a month of spends, Magnus shows your usual pace here.</Muted>}
        <Muted>{s?.lastSync ? `Gmail checked ${ago(s.lastSync)}` : "Gmail not checked yet"}{s?.gmailMode === "tap" ? " · reads only when you tap" : ""}{sum.offline ? " · offline" : ""}</Muted>
      </Card>

      {s?.needsLook ? (
        <Card onPress={() => router.push("/activity?filter=review")}>
          <Row style={{ justifyContent: "space-between" }}>
            <Body style={{ flex: 1 }}>{s.needsLook} spend{s.needsLook > 1 ? "s need" : " needs"} a quick look</Body>
            <Feather name="chevron-right" size={20} color={t.muted} />
          </Row>
        </Card>
      ) : null}

      <Row gap={12}>
        <Card style={{ flex: 1 }}>
          <Label>To exist</Label>
          <H3 style={{ fontFamily: font.mono }}>{s?.floor ? rupees(s.floor) : "—"}</H3>
          <Muted>Rent, bills, food, health. What a month needs.</Muted>
        </Card>
        <Card style={{ flex: 1 }}>
          <Label>Your usual</Label>
          <H3 style={{ fontFamily: font.mono }}>{s?.usual ? rupees(s.usual) : "—"}</H3>
          <Muted>{s?.months ? `Middle of your last ${s.months} month${s.months > 1 ? "s" : ""}.` : "Needs a month of spends."}</Muted>
        </Card>
      </Row>

      {s?.notes?.length ? (
        <Card>
          <Label>From Magnus</Label>
          {s.notes.map((n, i) => <Body key={i}>{n}</Body>)}
        </Card>
      ) : null}

      {s?.upcoming?.length ? (
        <Card>
          <Label>Coming up</Label>
          {s.upcoming.map((u) => (
            <Row key={u.merchant + u.on} style={{ justifyContent: "space-between" }}>
              <Body style={{ flex: 1 }}>{u.merchant} · {u.on.slice(8, 10)}/{u.on.slice(5, 7)}</Body>
              <Text style={{ fontFamily: font.mono, color: t.ink }}>{rupees(u.amount)}</Text>
            </Row>
          ))}
        </Card>
      ) : null}

      {!gmailOn ? (
        <Card edge={gold}>
          <Body>Connect Gmail and Magnus also reads bank and card alert emails, so you don't have to log every payment. It keeps the amount, place and date, and never sends mail.</Body>
          <Button small title="Allow Gmail" onPress={() => void askGoogle("gmail").then((ok) => { setGmailOn(ok); if (ok) void sync(); })} />
        </Card>
      ) : null}

      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <H3>Recent</H3>
        <Row gap={8}>
          {gmailOn ? <Button small kind="ghost" title="Check Gmail" busy={syncing} onPress={() => void sync()} /> : null}
          <Button small kind="ghost" title="All activity" onPress={() => router.push("/activity")} />
        </Row>
      </Row>
      {progress ? <Muted>{progress} It keeps going if you leave the app.</Muted> : null}
      {recent.data?.spends.length ? recent.data.spends.slice(0, 6).map((r) => (
        <SpendRow key={r.id} s={r} sources={r.sources} onPress={() => router.push(`/spend/${r.id}`)} />
      )) : <Muted>{recent.data ? "Nothing yet. Tell Magnus “450 chai with team” or tap + Log." : "Loading…"}</Muted>}

      <Row style={{ justifyContent: "space-between", marginTop: 12 }}>
        <Pressable onPress={() => setMonth(shiftMonth(month, -1))} hitSlop={12} accessibilityLabel="Previous month"><Feather name="chevron-left" size={24} color={t.ink} /></Pressable>
        <H3>Where it went · {monthLabel(month)}</H3>
        <Pressable disabled={month >= thisMonth()} onPress={() => setMonth(shiftMonth(month, 1))} hitSlop={12} accessibilityLabel="Next month">
          <Feather name="chevron-right" size={24} color={month >= thisMonth() ? t.line : t.ink} />
        </Pressable>
      </Row>
      {mon.data?.byCategory?.length ? mon.data.byCategory.map((c) => <CategoryBar key={c.category} category={c.category} amount={c.amount} max={maxCat} />)
        : <Muted>Nothing counted in {monthLabel(month)}.</Muted>}
      {month < thisMonth() ? <Button kind="secondary" title={`Read ${monthLabel(month).split(" ")[0]}'s letter`} onPress={() => router.push(`/letter?month=${month}`)} />
        : <Button kind="secondary" title="Last month's letter" onPress={() => router.push("/letter")} />}

      <LogSpendSheet visible={logging} onClose={() => setLogging(false)} onDone={(r) => {
        setLogging(false);
        setNote({ text: logOutcomeText(r), undo: () => undoLog(r), open: r.spend.id });
      }} />
    </Screen>
  );
}

function CategoryBar({ category, amount, max }: { category: SpendCategory; amount: number; max: number }) {
  const t = useTheme();
  const meta = CATEGORY_META[category] ?? CATEGORY_META.other;
  return (
    <View style={{ gap: 4 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <Body>{meta.label}</Body>
        <Text style={{ fontFamily: font.mono, fontSize: 14, color: t.ink }}>{rupees(amount)}</Text>
      </Row>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: t.sunk, overflow: "hidden" }}>
        <View style={{ width: `${(amount / max) * 100}%`, height: 6, backgroundColor: t.pillar.wealth }} />
      </View>
    </View>
  );
}
