import { router } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { Icon, MagnusMark } from "../components/Icon";
import { CategoryIcon, LinkText, LogSpendSheet, SpendRow, logOutcomeText } from "../components/SpendBits";
import { BackBar, Big, Body, Button, Card, Chip, Field, H1, H3, IconButton, Label, Mono, Muted, Notice, Row, Screen } from "../components/ui";
import { askGoogle, cachedGoogle, googleStatus } from "../lib/google";
import { useCached } from "../lib/hooks";
import { monthLabel, rupees, shiftMonth } from "../lib/money";
import { checkGmail, followSync, runningSync, syncLabel, undoLog } from "../lib/spendUndo";
import { CATEGORY_META, ago, counted, shortDate, spendsApi, type MoneySummary, type Spend, type SyncJob, type SpendCategory, type SpendMonth } from "../lib/spends";
import { font, tabular, tint, useTheme } from "../lib/theme";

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
  const over = isNow ? s?.pace === "over" : !!usual && spent > usual * 1.1;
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
      header={<BackBar right={<Row gap={8} style={{ paddingRight: 8 }}>
        <Button small kind="secondary" icon="receipt" title="Activity" onPress={() => router.push("/activity")} />
        <Button small icon="plus" title="Log" onPress={() => setLogging(true)} />
      </Row>} />}
      refreshControl={<RefreshControl refreshing={mon.loading} onRefresh={() => { void sum.refresh(); void mon.refresh(); }} />}
    >
      <Row style={{ justifyContent: "space-between" }}>
        <H1>Money</H1>
        <Row gap={0}>
          <IconButton icon="caret-left" label="Previous month" onPress={() => setMonth(shiftMonth(month, -1))} />
          <H3 style={{ minWidth: 84, textAlign: "center" }}>{monthLabel(month, true)}</H3>
          <IconButton icon="caret-right" label="Next month" disabled={isNow} onPress={() => setMonth(shiftMonth(month, 1))} />
        </Row>
      </Row>

      {gmail?.state === "reconnect" ? (
        <Notice alarm icon="warning-circle" title="Gmail stopped" line="Google ended the sign-in, so new bank emails aren't coming in. Tap to reconnect."
          onPress={() => void askGoogle("gmail").then(() => mon.refresh())} />
      ) : null}

      {note ? (
        <Card>
          <Body>{note.text}</Body>
          <Row gap={16}>
            {note.open ? <LinkText label="Edit" onPress={() => router.push(`/spend/${note.open}`)} /> : null}
            {note.undo ? <LinkText label="Undo" onPress={() => { const u = note.undo!; setNote(null); void u().catch((e) => Alert.alert("Undo failed", String(e))); }} /> : null}
            <LinkText label="Dismiss" onPress={() => setNote(null)} />
          </Row>
        </Card>
      ) : null}

      <View style={{ backgroundColor: t.dye.wealth, borderRadius: 24, padding: 20, gap: 10, overflow: "hidden" }}>
        <Text style={{ fontFamily: font.bodySemi, fontSize: 15, lineHeight: 20, color: t.onDye }}>Spent in {monthLabel(month).split(" ")[0]}</Text>
        <Row gap={12} style={{ alignItems: "baseline", flexWrap: "wrap" }}>
          <Big color={t.onDye}>{rupees(spent)}</Big>
          {usual ? <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, color: t.onDye }}>of a usual {rupees(usual)}</Text> : null}
        </Row>
        {usual ? (
          <>
            <View style={{ height: 10, borderRadius: 5, backgroundColor: tint(t.onDye, 0.2), marginVertical: 4 }}>
              <View style={{ width: `${Math.min(1, spent / scale) * 100}%`, height: 10, borderRadius: 5, backgroundColor: t.onDye }} />
              {isNow && s?.paceMark ? <View style={{ position: "absolute", left: `${Math.min(1, (s.paceMark * usual) / scale) * 100}%`, top: -4, width: 3, height: 18, borderRadius: 2, backgroundColor: t.onDye }} /> : null}
            </View>
            <Row gap={8}>
              <Icon name={over ? "warning-circle" : "check-circle"} size={18} color={t.onDye} />
              <Text style={{ flex: 1, fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 20, color: t.onDye }}>
                {isNow
                  ? `${s?.pace === "over" ? "Ahead of your usual pace" : s?.pace === "under" ? "Below your usual pace" : "About your usual pace"}, day ${s?.day ?? "–"} of ${s?.days ?? "–"}`
                  : spent > usual ? `${rupees(spent - usual)} more than usual` : `${rupees(usual - spent)} under usual`}
              </Text>
            </Row>
          </>
        ) : <Text style={{ fontFamily: font.body, fontSize: 15, lineHeight: 21, color: t.onDye }}>Once there's a month of spends, Magnus shows your usual here.</Text>}
      </View>
      {isNow && s?.safeThisWeek != null ? <Notice icon="wallet" pillar="wealth" title={`${rupees(s.safeThisWeek)} safe to spend this week`} /> : null}
      <Muted>
        {ins?.moved ? `Moved ${rupees(ins.moved)} (transfers, card bills) · ` : ""}{mon.data?.received ? `Received ${rupees(mon.data.received)} · ` : ""}
        {gmail?.readAt ? `Gmail read ${ago(gmail.readAt)}` : s?.lastSync ? `Gmail checked ${ago(s.lastSync)}` : "Gmail not checked yet"}{mon.offline ? " · offline" : ""}
      </Muted>

      {mon.data?.trend?.length ? <MonthStrip trend={mon.data.trend} month={month} usual={usual} onPick={setMonth} /> : null}

      {ins && (ins.unknown.count || unusualCount || ins.possibleDuplicates || ins.unread) ? (
        <View style={{ gap: 6 }}>
          <Label>Needs a look</Label>
          <Row style={{ flexWrap: "wrap" }}>
            {ins.unknown.count || ins.unread ? <Chip icon="question" label={`${ins.unknown.count + ins.unread} unknown${ins.unknown.amount ? ` · ${rupees(ins.unknown.amount)}` : ""}`} onPress={() => router.push(`/sort?month=${month}`)} /> : null}
            {unusualCount ? <Chip icon="eye" label={`${unusualCount} unusual`} selected={filter === "unusual"} onPress={() => pick("unusual")} /> : null}
            {ins.possibleDuplicates ? <Chip icon="copy" label={`${ins.possibleDuplicates} maybe twice`} onPress={() => router.push("/activity?filter=review")} /> : null}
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
              <Row gap={12} style={{ paddingVertical: 5 }}>
                <CategoryIcon category={x.category} />
                <Body numberOfLines={1} style={{ flex: 1 }}>{x.merchant ?? "Unknown"} <Muted>· {shortDate(x.spent_at)}{ins.flags[x.id] && ins.flags[x.id] !== "big" ? ` · ${ins.flags[x.id]}` : ""}</Muted></Body>
                <Mono color={t.ink}>{rupees(x.amount)}</Mono>
              </Row>
            </Pressable>
          )) : ins.payees.map((p) => (
            <Pressable key={p.merchant} onPress={() => { setFilter("all"); setQuery(p.merchant); }}>
              <Row gap={12} style={{ paddingVertical: 5 }}>
                <CategoryIcon category={p.category} />
                <Body numberOfLines={1} style={{ flex: 1 }}>{p.merchant} <Muted>· {p.count} times</Muted></Body>
                <Mono color={t.ink}>{rupees(p.amount)}</Mono>
              </Row>
            </Pressable>
          ))}
        </Card>
      ) : null}

      {isNow && s?.notes?.length ? (
        <Card>
          <Row gap={8}><MagnusMark size={18} /><Label>From Magnus</Label></Row>
          {s.notes.map((n, i) => <Body key={i}>{n}</Body>)}
        </Card>
      ) : null}

      {isNow ? (
        <Row gap={12} style={{ alignItems: "stretch" }}>
          <Card style={{ flex: 1 }}>
            <Icon name="key" size={22} color={t.muted} />
            <Label>To exist</Label>
            <H3 style={tabular}>{s?.floor ? rupees(s.floor) : "—"}</H3>
            <Muted>Rent, bills, food, health. What a month needs.</Muted>
          </Card>
          <Card style={{ flex: 1 }}>
            <Icon name="calendar-dots" size={22} color={t.muted} />
            <Label>Coming up</Label>
            {s?.upcoming?.length ? s.upcoming.slice(0, 3).map((u) => (
              <Muted key={u.merchant + u.on}>{u.merchant} · {u.on.slice(8, 10)}/{u.on.slice(5, 7)} · {rupees(u.amount)}</Muted>
            )) : <Muted>No repeat bills due soon.</Muted>}
          </Card>
        </Row>
      ) : null}

      {!gmailOn ? (
        <Card>
          <Icon name="envelope-simple" size={26} />
          <Body>Connect Gmail and Magnus also reads bank and card alert emails, so you don't have to log every payment. It keeps the amount, place and date, and never sends mail.</Body>
          <Button small title="Allow Gmail" onPress={() => void askGoogle("gmail").then((ok) => { setGmailOn(ok); if (ok) void sync(); })} />
        </Card>
      ) : null}

      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <H3>{filter === "all" ? "All spends" : filter === "unusual" ? "Unusual" : filter === "unknown" ? "Unknown" : CATEGORY_META[filter]?.label ?? "Spends"}</H3>
        {gmailOn && isNow ? <Button small kind="ghost" icon="arrow-clockwise" title="Check Gmail" busy={syncing} onPress={() => void sync()} /> : null}
      </Row>
      {progress ? <Muted>{progress} It keeps going if you leave the app.</Muted> : null}
      <Field value={query} onChangeText={setQuery} placeholder="Search payee or note" />
      <Row style={{ flexWrap: "wrap" }}>
        <Chip icon="sort-ascending" label="Newest" selected={sort === "new"} onPress={() => setSort("new")} />
        <Chip icon="chart-bar" label="Biggest" selected={sort === "big"} onPress={() => setSort("big")} />
        {filter !== "all" ? <Chip label="Show all" onPress={() => setFilter("all")} /> : null}
      </Row>
      {list.length ? list.slice(0, shown).map((r) => (
        <SpendRow key={r.id} s={r} onPress={() => router.push(`/spend/${r.id}`)}
          right={ins?.flags[r.id] ? <Muted style={{ color: t.ink }}>{ins.flags[r.id] === "big" ? "Big spend" : ins.flags[r.id]}</Muted> : undefined} />
      )) : <Muted>{mon.data ? (query || filter !== "all" ? "Nothing matches." : "Nothing yet. Tell Magnus “450 chai with team” or tap Log.") : "Loading…"}</Muted>}
      {list.length > shown ? <Button kind="ghost" title={`Show ${Math.min(30, list.length - shown)} more`} onPress={() => setShown(shown + 30)} /> : null}

      {month < thisMonth() ? <Button kind="secondary" icon="envelope-simple" title={`Read ${monthLabel(month).split(" ")[0]}'s letter`} onPress={() => router.push(`/letter?month=${month}`)} />
        : <Button kind="secondary" icon="envelope-simple" title="Last month's letter" onPress={() => router.push("/letter")} />}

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
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, height: 84 }}>
      {trend.map((x) => (
        <Pressable key={x.month} onPress={() => onPick(x.month)} accessibilityLabel={`${monthLabel(x.month)}: ${rupees(x.spent)}`}
          style={{ flex: 1, alignItems: "center", gap: 4, height: "100%", justifyContent: "flex-end" }}>
          <View style={{ width: "78%", height: Math.max(2, (x.spent / max) * 58), borderRadius: 6, backgroundColor: x.month === month ? t.dye.wealth : t.raised }} />
          <Text style={{ fontFamily: font.body, fontSize: 13, color: x.month === month ? t.ink : t.muted }}>{monthLabel(x.month, true).slice(0, 3)}</Text>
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
  // Against the usual for this category, only when the gap is worth noticing.
  const diff = usual ? (amount - usual) / usual : null;
  const delta = diff != null && Math.abs(diff) >= 0.2 && Math.abs(amount - (usual ?? 0)) >= 500 ? Math.round(Math.abs(diff) * 100) : null;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }} 
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, padding: 6, margin: -6, borderRadius: 16, backgroundColor: selected ? t.raised : pressed ? t.sunk : "transparent" })}>
      <CategoryIcon category={category} />
      <View style={{ flex: 1, gap: 6 }}>
        <Row style={{ justifyContent: "space-between" }}>
          <Row gap={6}>
            <Body>{meta.label}</Body>
            {delta ? <><Icon name={diff! > 0 ? "arrow-up" : "arrow-down"} size={13} color={diff! > 0 ? t.critical : t.muted} /><Muted accessibilityLabel={`${delta}% ${diff! > 0 ? "more" : "less"} than usual`}>{delta}%</Muted></> : null}
          </Row>
          <Mono color={t.ink}>{rupees(amount)}</Mono>
        </Row>
        <View style={{ height: 8, borderRadius: 4, backgroundColor: t.sunk, overflow: "hidden" }}>
          <View style={{ width: `${(amount / max) * 100}%`, height: 8, borderRadius: 4, backgroundColor: t.dye.wealth }} />
        </View>
      </View>
    </Pressable>
  );
}
