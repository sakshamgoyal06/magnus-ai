import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { LinkText, LogSpendSheet, SpendRow, logOutcomeText } from "../components/SpendBits";
import { Big, Body, Button, Card, Chip, Field, H1, H3, Label, Muted, Row, Screen } from "../components/ui";
import { askGoogle, cachedGoogle, googleStatus } from "../lib/google";
import { useCached } from "../lib/hooks";
import { monthLabel, rupees, shiftMonth } from "../lib/money";
import { checkGmail, followSync, runningSync, syncLabel, undoLog } from "../lib/spendUndo";
import { CATEGORY_META, ago, counted, shortDate, spendsApi, type MoneySummary, type Spend, type SyncJob, type SpendCategory, type SpendMonth } from "../lib/spends";
import { font, useTheme } from "../lib/theme";

const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

type Sort = "new" | "big";
type Filter = "all" | "unusual" | "unknown" | SpendCategory;

/**
 * Money, one month at a time: the number against your usual with a thin pace bar, six months at a
 * glance, what needs a look, where it went, the biggest spends and payees, and every spend with sort,
 * filter and search. This month also shows Magnus's notes, what a month needs and what's coming up.
 */
export default function Money() {
  const t = useTheme();
  const gold = t.pillar.wealth;
  const sum = useCached<MoneySummary>("money.summary", () => spendsApi.summary(), ["spends"]);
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

  const ins = mon.data?.insights;
  const isNow = month === thisMonth();
  const spent = mon.data?.spent ?? 0;
  const usual = ins?.usual ?? s?.usual ?? null;
  const scale = Math.max(1, spent, usual ?? 0);
  const paceColor = !isNow ? (usual && spent > usual * 1.1 ? t.critical : gold) : s?.pace === "over" ? t.critical : s?.pace === "under" ? t.pillar.health : gold;
  const maxCat = Math.max(1, ...(mon.data?.byCategory ?? []).map((c) => c.amount));
  const gmail = mon.data?.gmail;

  // The month's list: sort, filter and search all on the phone.
  const [sort, setSort] = useState<Sort>("new");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [topBy, setTopBy] = useState<"spends" | "payees">("spends");
  useEffect(() => { setFilter("all"); setQuery(""); }, [month]);
  const list = useMemo(() => {
    const flags = ins?.flags ?? {};
    const q = query.trim().toLowerCase();
    let xs = (mon.data?.spends ?? []).filter((x) => !x.deleted_at);
    if (filter === "unusual") xs = xs.filter((x) => flags[x.id]);
    else if (filter === "unknown") xs = xs.filter((x) => x.category === "other" && counted(x) > 0);
    else if (filter !== "all") xs = xs.filter((x) => x.category === filter);
    if (q) xs = xs.filter((x) => `${x.merchant ?? ""} ${x.reason ?? ""} ${x.notes ?? ""}`.toLowerCase().includes(q));
    return sort === "big" ? [...xs].sort((a, b) => b.amount - a.amount) : xs;
  }, [mon.data, ins, filter, sort, query]);
  const [shown, setShown] = useState(15);
  useEffect(() => setShown(15), [month, filter, sort, query]);
  const unusualCount = Object.keys(ins?.flags ?? {}).length;
  const pick = (f: Filter) => setFilter(filter === f ? "all" : f);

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
      refreshControl={<RefreshControl refreshing={mon.loading} onRefresh={() => { void sum.refresh(); void mon.refresh(); }} />}
    >
      <Row style={{ justifyContent: "space-between" }}>
        <H1>Money</H1>
        <Row gap={4}>
          <Pressable onPress={() => setMonth(shiftMonth(month, -1))} hitSlop={12} accessibilityLabel="Previous month"><Feather name="chevron-left" size={24} color={t.ink} /></Pressable>
          <H3 style={{ minWidth: 112, textAlign: "center" }}>{monthLabel(month, true)}</H3>
          <Pressable disabled={isNow} onPress={() => setMonth(shiftMonth(month, 1))} hitSlop={12} accessibilityLabel="Next month">
            <Feather name="chevron-right" size={24} color={isNow ? t.line : t.ink} />
          </Pressable>
        </Row>
      </Row>

      {gmail?.state === "reconnect" ? (
        <Card edge={t.critical} onPress={() => void askGoogle("gmail").then(() => mon.refresh())}>
          <Body style={{ color: t.critical }}>Gmail stopped. Google ended the sign-in, so new bank emails aren't coming in.</Body>
          <LinkText label="Reconnect Google" onPress={() => void askGoogle("gmail").then(() => mon.refresh())} />
        </Card>
      ) : null}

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
        <Label>Spent in {monthLabel(month).split(" ")[0]}</Label>
        <Row style={{ alignItems: "baseline", justifyContent: "space-between" }}>
          <Big color={gold}>{rupees(spent)}</Big>
          {usual ? <Muted>usual {rupees(usual)}</Muted> : null}
        </Row>
        {usual ? (
          <>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: t.sunk, marginTop: 4 }}>
              <View style={{ width: `${Math.min(1, spent / scale) * 100}%`, height: 6, borderRadius: 3, backgroundColor: paceColor }} />
              {isNow && s?.paceMark ? <View style={{ position: "absolute", left: `${Math.min(1, (s.paceMark * usual) / scale) * 100}%`, top: -3, width: 2, height: 12, backgroundColor: t.ink }} /> : null}
            </View>
            <Muted>
              {isNow
                ? `${s?.pace === "over" ? "Ahead of your usual pace" : s?.pace === "under" ? "Below your usual pace" : "About your usual pace"} · day ${s?.day ?? "–"} of ${s?.days ?? "–"}`
                : spent > usual ? `${rupees(spent - usual)} more than usual` : `${rupees(usual - spent)} under usual`}
            </Muted>
            {isNow && s?.safeThisWeek != null ? <Body>Safe to spend this week: <Text style={{ fontFamily: font.mono, color: t.ink }}>{rupees(s.safeThisWeek)}</Text></Body> : null}
          </>
        ) : <Muted>Once there's a month of spends, Magnus shows your usual here.</Muted>}
        <Muted>
          {ins?.moved ? `Moved ${rupees(ins.moved)} (transfers, card bills) · ` : ""}{mon.data?.received ? `Received ${rupees(mon.data.received)} · ` : ""}
          {gmail?.readAt ? `Gmail read ${ago(gmail.readAt)}` : s?.lastSync ? `Gmail checked ${ago(s.lastSync)}` : "Gmail not checked yet"}{mon.offline ? " · offline" : ""}
        </Muted>
      </Card>

      {mon.data?.trend?.length ? <MonthStrip trend={mon.data.trend} month={month} usual={usual} onPick={setMonth} /> : null}

      {ins && (ins.unknown.count || unusualCount || ins.possibleDuplicates || ins.unread) ? (
        <View style={{ gap: 6 }}>
          <Label>Needs a look</Label>
          <Row style={{ flexWrap: "wrap" }}>
            {ins.unknown.count || ins.unread ? <Chip label={`${ins.unknown.count + ins.unread} unknown${ins.unknown.amount ? ` · ${rupees(ins.unknown.amount)}` : ""}`} onPress={() => router.push(`/sort?month=${month}`)} /> : null}
            {unusualCount ? <Chip label={`${unusualCount} unusual`} selected={filter === "unusual"} onPress={() => pick("unusual")} /> : null}
            {ins.possibleDuplicates ? <Chip label={`${ins.possibleDuplicates} maybe twice`} onPress={() => router.push("/activity?filter=review")} /> : null}
          </Row>
        </View>
      ) : null}

      <H3>Where it went</H3>
      {mon.data?.byCategory?.length ? mon.data.byCategory.map((c) => (
        <CategoryBar key={c.category} category={c.category} amount={c.amount} max={maxCat} usual={ins?.categoryUsual?.[c.category] ?? null}
          selected={filter === c.category} onPress={() => pick(c.category)} />
      )) : <Muted>Nothing counted in {monthLabel(month)}.</Muted>}

      {ins?.top?.length ? (
        <Card>
          <Row style={{ justifyContent: "space-between" }}>
            <Label>Biggest</Label>
            <Row gap={6}>
              <Chip label="Spends" selected={topBy === "spends"} onPress={() => setTopBy("spends")} />
              <Chip label="Payees" selected={topBy === "payees"} onPress={() => setTopBy("payees")} />
            </Row>
          </Row>
          {topBy === "spends" ? ins.top.map((x) => (
            <Pressable key={x.id} onPress={() => router.push(`/spend/${x.id}`)}>
              <Row style={{ justifyContent: "space-between", paddingVertical: 4 }}>
                <Body numberOfLines={1} style={{ flex: 1 }}>{x.merchant ?? "Unknown"} <Muted>· {shortDate(x.spent_at)}{ins.flags[x.id] && ins.flags[x.id] !== "big" ? ` · ${ins.flags[x.id]}` : ""}</Muted></Body>
                <Text style={{ fontFamily: font.mono, color: t.ink }}>{rupees(x.amount)}</Text>
              </Row>
            </Pressable>
          )) : ins.payees.map((p) => (
            <Pressable key={p.merchant} onPress={() => { setFilter("all"); setQuery(p.merchant); }}>
              <Row style={{ justifyContent: "space-between", paddingVertical: 4 }}>
                <Body numberOfLines={1} style={{ flex: 1 }}>{p.merchant} <Muted>· {p.count}×</Muted></Body>
                <Text style={{ fontFamily: font.mono, color: t.ink }}>{rupees(p.amount)}</Text>
              </Row>
            </Pressable>
          ))}
        </Card>
      ) : null}

      {isNow && s?.notes?.length ? (
        <Card>
          <Label>From Magnus</Label>
          {s.notes.map((n, i) => <Body key={i}>{n}</Body>)}
        </Card>
      ) : null}

      {isNow ? (
        <Row gap={12}>
          <Card style={{ flex: 1 }}>
            <Label>To exist</Label>
            <H3 style={{ fontFamily: font.mono }}>{s?.floor ? rupees(s.floor) : "—"}</H3>
            <Muted>Rent, bills, food, health. What a month needs.</Muted>
          </Card>
          <Card style={{ flex: 1 }}>
            <Label>Coming up</Label>
            {s?.upcoming?.length ? s.upcoming.slice(0, 3).map((u) => (
              <Muted key={u.merchant + u.on}>{u.merchant} · {u.on.slice(8, 10)}/{u.on.slice(5, 7)} · {rupees(u.amount)}</Muted>
            )) : <Muted>No repeat bills due soon.</Muted>}
          </Card>
        </Row>
      ) : null}

      {!gmailOn ? (
        <Card edge={gold}>
          <Body>Connect Gmail and Magnus also reads bank and card alert emails, so you don't have to log every payment. It keeps the amount, place and date, and never sends mail.</Body>
          <Button small title="Allow Gmail" onPress={() => void askGoogle("gmail").then((ok) => { setGmailOn(ok); if (ok) void sync(); })} />
        </Card>
      ) : null}

      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <H3>{filter === "all" ? "All spends" : filter === "unusual" ? "Unusual" : filter === "unknown" ? "Unknown" : CATEGORY_META[filter]?.label ?? "Spends"}</H3>
        {gmailOn && isNow ? <Button small kind="ghost" title="Check Gmail" busy={syncing} onPress={() => void sync()} /> : null}
      </Row>
      {progress ? <Muted>{progress} It keeps going if you leave the app.</Muted> : null}
      <Field value={query} onChangeText={setQuery} placeholder="Search payee or note" />
      <Row style={{ flexWrap: "wrap" }}>
        <Chip label="Newest" selected={sort === "new"} onPress={() => setSort("new")} />
        <Chip label="Biggest" selected={sort === "big"} onPress={() => setSort("big")} />
        {filter !== "all" ? <Chip label="Show all" onPress={() => setFilter("all")} /> : null}
      </Row>
      {list.length ? list.slice(0, shown).map((r) => (
        <SpendRow key={r.id} s={r} onPress={() => router.push(`/spend/${r.id}`)}
          right={ins?.flags[r.id] ? <Muted style={{ color: t.critical }}>{ins.flags[r.id] === "big" ? "Big spend" : ins.flags[r.id]}</Muted> : undefined} />
      )) : <Muted>{mon.data ? (query || filter !== "all" ? "Nothing matches." : "Nothing yet. Tell Magnus “450 chai with team” or tap + Log.") : "Loading…"}</Muted>}
      {list.length > shown ? <Button kind="ghost" title={`Show ${Math.min(30, list.length - shown)} more`} onPress={() => setShown(shown + 30)} /> : null}

      {month < thisMonth() ? <Button kind="secondary" title={`Read ${monthLabel(month).split(" ")[0]}'s letter`} onPress={() => router.push(`/letter?month=${month}`)} />
        : <Button kind="secondary" title="Last month's letter" onPress={() => router.push("/letter")} />}

      <LogSpendSheet visible={logging} onClose={() => setLogging(false)} onDone={(r) => {
        setLogging(false);
        setNote({ text: logOutcomeText(r), undo: () => undoLog(r), open: r.spend.id });
      }} />
    </Screen>
  );
}

/** Six thin bars, one per month; the chosen one in colour. Tap a bar to open that month. */
function MonthStrip({ trend, month, usual, onPick }: { trend: { month: string; spent: number }[]; month: string; usual: number | null; onPick: (m: string) => void }) {
  const t = useTheme();
  const max = Math.max(1, usual ?? 0, ...trend.map((x) => x.spent));
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, height: 64 }}>
      {trend.map((x) => (
        <Pressable key={x.month} onPress={() => onPick(x.month)} accessibilityLabel={`${monthLabel(x.month)}: ${rupees(x.spent)}`}
          style={{ flex: 1, alignItems: "center", gap: 4, height: "100%", justifyContent: "flex-end" }}>
          <View style={{ width: "60%", height: Math.max(2, (x.spent / max) * 44), borderRadius: 3, backgroundColor: x.month === month ? t.pillar.wealth : t.line }} />
          <Text style={{ fontFamily: font.body, fontSize: 11, color: x.month === month ? t.ink : t.muted }}>{monthLabel(x.month, true).slice(0, 3)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function CategoryBar({ category, amount, max, usual, selected, onPress }: {
  category: SpendCategory; amount: number; max: number; usual: number | null; selected: boolean; onPress: () => void;
}) {
  const t = useTheme();
  const meta = CATEGORY_META[category] ?? CATEGORY_META.other;
  // ▲/▼ against the usual for this category, only when the gap is worth noticing.
  const diff = usual ? (amount - usual) / usual : null;
  const delta = diff != null && Math.abs(diff) >= 0.2 && Math.abs(amount - (usual ?? 0)) >= 500
    ? `${diff > 0 ? "▲" : "▼"}${Math.round(Math.abs(diff) * 100)}%` : null;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }} style={{ gap: 4, opacity: 1 }}>
      <Row style={{ justifyContent: "space-between" }}>
        <Body style={{ color: selected ? t.pillar.wealth : t.ink }}>{meta.label}{delta ? <Text style={{ color: diff! > 0 ? t.critical : t.pillar.health, fontSize: 13 }}>  {delta}</Text> : null}</Body>
        <Text style={{ fontFamily: font.mono, fontSize: 14, color: t.ink }}>{rupees(amount)}</Text>
      </Row>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: t.sunk, overflow: "hidden" }}>
        <View style={{ width: `${(amount / max) * 100}%`, height: 6, backgroundColor: t.pillar.wealth, opacity: selected ? 1 : 0.8 }} />
      </View>
    </Pressable>
  );
}
