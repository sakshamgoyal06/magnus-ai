import { router } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { Icon } from "../components/Icon";
import { CategoryIcon, LinkText, LogSpendSheet, SpendRow, logOutcomeText } from "../components/SpendBits";
import { BackBar, Big, Body, Button, Card, Divider, Few, Field, H1, H3, IconButton, Mono, Muted, NavRow, Notice, Panel, Row, Screen, Segments } from "../components/ui";
import { askGoogle, cachedGoogle, googleStatus } from "../lib/google";
import { useCached } from "../lib/hooks";
import { monthLabel, rupees, shiftMonth } from "../lib/money";
import { checkGmail, followSync, runningSync, syncLabel, undoLog } from "../lib/spendUndo";
import { CATEGORY_META, ago, spendsApi, type MoneySummary, type Spend, type SyncJob, type SpendCategory, type SpendMonth } from "../lib/spends";
import { font, tint, useTheme } from "../lib/theme";

const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

type View_ = "new" | "big" | "payees";
/** How many spends show before you ask for more. */
const FIRST = 6;

/**
 * Money, one month at a time. The month against your usual, then a panel each for what needs a look, where it went
 * (tap a category to see its spends right there), what Magnus noticed, what's coming, the months side by side, and
 * every spend by newest, biggest or payee.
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
  const gmail = mon.data?.gmail;

  // Everything counted this month, and what a tap on a category or on "unusual" opens in place.
  const all = useMemo(() => (mon.data?.spends ?? []).filter((x) => !x.deleted_at), [mon.data]);
  const [openCat, setOpenCat] = useState<SpendCategory | null>(null);
  const [openUnusual, setOpenUnusual] = useState(false);
  const cats = mon.data?.byCategory ?? [];
  const maxCat = Math.max(1, ...cats.map((c) => c.amount));
  const unusual = all.filter((x) => ins?.flags?.[x.id]);

  // The month's list: newest, biggest or by payee, and search, all on the phone.
  const [view, setView] = useState<View_>("new");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(FIRST);
  useEffect(() => { setQuery(""); setOpenCat(null); setOpenUnusual(false); }, [month]);
  useEffect(() => setShown(FIRST), [month, view, query]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const xs = q ? all.filter((x) => `${x.merchant ?? ""} ${x.reason ?? ""} ${x.notes ?? ""}`.toLowerCase().includes(q)) : all;
    return view === "big" ? [...xs].sort((a, b) => b.amount - a.amount) : xs;
  }, [all, view, query]);

  const row = (x: Spend) => (
    <SpendRow key={x.id} s={x} onPress={() => router.push(`/spend/${x.id}`)}
      right={ins?.flags[x.id] ? <Muted style={{ color: t.ink }}>{ins.flags[x.id] === "big" ? "Big spend" : ins.flags[x.id]}</Muted> : undefined} />
  );
  const toSort = ins ? ins.unknown.count + ins.unread : 0;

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
        {isNow && s?.safeThisWeek != null ? (
          <Row gap={8}>
            <Icon name="wallet" size={18} color={t.onDye} />
            <Text style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 15, lineHeight: 20, color: t.onDye }}>{rupees(s.safeThisWeek)} safe to spend this week</Text>
          </Row>
        ) : null}
      </View>

      {ins && (toSort || unusual.length || ins.possibleDuplicates) ? (
        <Panel tone="alert" icon="eye" title="Needs a look">
          <View>
            {toSort ? <NavRow tone="alert" icon="question" label={`${toSort} unknown`} line={ins.unknown.amount ? `${rupees(ins.unknown.amount)} not in a category yet` : null} onPress={() => router.push(`/sort?month=${month}`)} /> : null}
            {ins.possibleDuplicates ? <NavRow tone="alert" icon="copy" label={`${ins.possibleDuplicates} maybe counted twice`} onPress={() => router.push("/activity?filter=review")} /> : null}
            {unusual.length ? <NavRow tone="alert" icon="warning-circle" label={`${unusual.length} unusual`} onPress={() => setOpenUnusual(!openUnusual)} right={<Icon name={openUnusual ? "caret-up" : "caret-down"} size={14} color={t.muted} />} /> : null}
            {openUnusual ? <Few items={unusual} max={4}>{row}</Few> : null}
          </View>
        </Panel>
      ) : null}

      <Panel tone="wealth" icon="wallet" title="Where it went">
        {cats.length ? (
          <Few items={cats} max={5}>{(c) => (
            <View key={c.category}>
              <CategoryBar category={c.category} amount={c.amount} max={maxCat} usual={ins?.categoryUsual?.[c.category] ?? null}
                open={openCat === c.category} onPress={() => setOpenCat(openCat === c.category ? null : c.category)} />
              {openCat === c.category ? <View style={{ paddingBottom: 6 }}><Few items={all.filter((x) => x.category === c.category)} max={4}>{row}</Few><Divider tone="wealth" /></View> : null}
            </View>
          )}</Few>
        ) : <Muted>Nothing counted in {monthLabel(month)}.</Muted>}
      </Panel>

      {isNow && s?.notes?.length ? (
        <Panel tone="mind" icon="magnus" title="Magnus noticed">
          <Few items={s.notes} max={2}>{(n, i) => <Body key={i} style={{ paddingVertical: 4 }}>{n}</Body>}</Few>
        </Panel>
      ) : null}

      {isNow && (s?.upcoming?.length || s?.floor) ? (
        <Panel tone="time" icon="calendar-dots" title="What's ahead" line={s.floor ? `A month needs about ${rupees(s.floor)} for rent, bills, food and health.` : null}>
          {s.upcoming?.length ? (
            <Few items={s.upcoming} max={3}>{(u) => (
              <Row key={u.merchant + u.on} gap={12} style={{ minHeight: 40 }}>
                <Mono style={{ width: 52 }}>{dayMonth(u.on)}</Mono>
                <Body numberOfLines={1} style={{ flex: 1 }}>{u.merchant}</Body>
                <Mono color={t.ink}>{rupees(u.amount)}</Mono>
              </Row>
            )}</Few>
          ) : <Muted>No repeat bills due soon.</Muted>}
        </Panel>
      ) : null}

      {mon.data?.trend?.length ? (
        <Panel icon="chart-bar" title="Month by month" line={[ins?.moved ? `Moved ${rupees(ins.moved)} (transfers, card bills)` : null, mon.data.received ? `Received ${rupees(mon.data.received)}` : null].filter(Boolean).join(" · ") || null}>
          <MonthStrip trend={mon.data.trend} month={month} usual={usual} onPick={setMonth} />
        </Panel>
      ) : null}

      <Panel icon="receipt" title="All spends" right={all.length ? String(all.length) : null}>
        {all.length ? <Segments<View_> value={view} onChange={setView} options={[{ key: "new", label: "Newest" }, { key: "big", label: "Biggest" }, ...(ins?.payees?.length ? [{ key: "payees" as const, label: "Payees" }] : [])]} /> : null}
        {view === "payees" && ins?.payees?.length ? (
          <View>{ins.payees.map((p) => (
            <Pressable key={p.merchant} accessibilityRole="button" onPress={() => { setQuery(p.merchant); setView("new"); }} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
              <Row gap={12} style={{ minHeight: 50 }}>
                <CategoryIcon category={p.category} />
                <View style={{ flex: 1 }}><Body numberOfLines={1}>{p.merchant}</Body><Muted>{p.count} times</Muted></View>
                <Mono color={t.ink}>{rupees(p.amount)}</Mono>
              </Row>
            </Pressable>
          ))}</View>
        ) : (
          <>
            {all.length ? <Field value={query} onChangeText={setQuery} placeholder="Search payee or note" /> : null}
            {list.length ? <View>{list.slice(0, shown).map(row)}</View>
              : <Muted>{mon.data ? (query ? "Nothing matches." : "Nothing yet. Tell Magnus “450 chai with team” or tap Log.") : "Loading…"}</Muted>}
            {list.length > shown ? <Button small kind="ghost" title={`Show ${Math.min(30, list.length - shown)} more`} onPress={() => setShown(shown + 30)} /> : null}
          </>
        )}
      </Panel>

      <Panel icon="envelope-simple" title="From Gmail" line={gmail?.readAt ? `Read ${ago(gmail.readAt)}` : s?.lastSync ? `Checked ${ago(s.lastSync)}` : "Not checked yet"}
        right={gmailOn && isNow ? <Button small kind="secondary" icon="arrow-clockwise" title="Check" busy={syncing} onPress={() => void sync()} /> : null}>
        {progress ? <Muted>{progress} It keeps going if you leave the app.</Muted> : null}
        {!gmailOn ? (
          <>
            <Body>Connect Gmail and Magnus also reads bank and card alert emails, so you don't have to log every payment. It keeps the amount, place and date, and never sends mail.</Body>
            <Button small title="Allow Gmail" onPress={() => void askGoogle("gmail").then((ok) => { setGmailOn(ok); if (ok) void sync(); })} />
          </>
        ) : null}
      </Panel>
      {month < thisMonth() ? <Button kind="secondary" icon="envelope-simple" title={`Read ${monthLabel(month).split(" ")[0]}'s letter`} onPress={() => router.push(`/letter?month=${month}`)} />
        : <Button kind="secondary" icon="envelope-simple" title="Last month's letter" onPress={() => router.push("/letter")} />}
      {mon.offline ? <Muted>Offline. This is what the phone last saw.</Muted> : null}

      <LogSpendSheet visible={logging} onClose={() => setLogging(false)} onDone={(r) => {
        setLogging(false);
        setNote({ text: logOutcomeText(r), undo: () => undoLog(r), open: r.spend.id });
      }} />
    </Screen>
  );
}

/** "2026-12-30" as "30 Dec". */
const dayMonth = (ymd: string) => new Date(`${ymd.slice(0, 10)}T12:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** Six thin bars, one per month; the chosen one in colour. Tap a bar to open that month. */
function MonthStrip({ trend, month, usual, onPick }: { trend: { month: string; spent: number }[]; month: string; usual: number | null; onPick: (m: string) => void }) {
  const t = useTheme();
  const max = Math.max(1, usual ?? 0, ...trend.map((x) => x.spent));
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, height: 84 }}>
      {trend.map((x) => (
        <Pressable key={x.month} onPress={() => onPick(x.month)} accessibilityLabel={`${monthLabel(x.month)}: ${rupees(x.spent)}`}
          style={{ flex: 1, alignItems: "center", gap: 4, height: "100%", justifyContent: "flex-end" }}>
          <View style={{ width: "78%", height: Math.max(2, (x.spent / max) * 58), borderRadius: 6, backgroundColor: x.month === month ? t.dye.wealth : t.wash }} />
          <Text style={{ fontFamily: font.body, fontSize: 13, color: x.month === month ? t.ink : t.muted }}>{monthLabel(x.month, true).slice(0, 3)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function CategoryBar({ category, amount, max, usual, open, onPress }: {
  category: SpendCategory; amount: number; max: number; usual: number | null; open: boolean; onPress: () => void;
}) {
  const t = useTheme();
  const meta = CATEGORY_META[category] ?? CATEGORY_META.other;
  // Against the usual for this category, only when the gap is worth noticing.
  const diff = usual ? (amount - usual) / usual : null;
  const delta = diff != null && Math.abs(diff) >= 0.2 && Math.abs(amount - (usual ?? 0)) >= 500 ? Math.round(Math.abs(diff) * 100) : null;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded: open }}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
      <CategoryIcon category={category} />
      <View style={{ flex: 1, gap: 6 }}>
        <Row style={{ justifyContent: "space-between" }}>
          <Row gap={6}>
            <Body>{meta.label}</Body>
            {delta ? <><Icon name={diff! > 0 ? "arrow-up" : "arrow-down"} size={13} color={diff! > 0 ? t.critical : t.muted} /><Muted accessibilityLabel={`${delta}% ${diff! > 0 ? "more" : "less"} than usual`}>{delta}%</Muted></> : null}
          </Row>
          <Mono color={t.ink}>{rupees(amount)}</Mono>
        </Row>
        <View style={{ height: 8, borderRadius: 4, backgroundColor: t.wash, overflow: "hidden" }}>
          <View style={{ width: `${(amount / max) * 100}%`, height: 8, borderRadius: 4, backgroundColor: t.dye.wealth }} />
        </View>
      </View>
      <Icon name={open ? "caret-up" : "caret-down"} size={14} color={t.muted} />
    </Pressable>
  );
}
