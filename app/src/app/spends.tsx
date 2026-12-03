import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { Big, Body, Button, Card, Chip, Field, H1, H3, Label, Muted, Pill, Row, Screen, Sheet } from "../components/ui";
import { askGoogle, cachedGoogle } from "../lib/google";
import { useCached } from "../lib/hooks";
import { monthLabel, rupees, shiftMonth } from "../lib/money";
import {
  CATEGORY_META, NOT_SPENDING, SPEND_CATEGORIES, spendsApi, type Spend, type SpendCategory, type SpendMonth,
} from "../lib/spends";
import { font, useTheme } from "../lib/theme";

const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** Wealth → Spends: what went out this month, by category, read from bank alert emails in Gmail. */
export default function Spends() {
  const t = useTheme();
  const gold = t.pillar.wealth;
  const [month, setMonth] = useState(thisMonth());
  const { data, loading, refresh, offline, error } = useCached<SpendMonth>(`spends.${month}`, () => spendsApi.month(month), ["spends"]);
  const [filter, setFilter] = useState<SpendCategory | null>(null);
  const [editing, setEditing] = useState<Spend | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState<{ text: string; undo?: () => Promise<unknown> } | null>(null);
  const [gmailOn, setGmailOn] = useState(cachedGoogle()?.features.gmail ?? true);

  async function sync() {
    setSyncing(true);
    try {
      const r = await spendsApi.sync();
      setNote({ text: r.added ? `${r.added} new spend${r.added > 1 ? "s" : ""} from Gmail.` : "Up to date. No new bank emails." });
    } catch (e) {
      Alert.alert("Couldn't check Gmail", e instanceof Error ? e.message : String(e));
    } finally { setSyncing(false); }
  }

  const shown = useMemo(
    () => (data?.spends ?? []).filter((s) => !filter || s.category === filter),
    [data, filter],
  );
  const maxCat = Math.max(1, ...(data?.byCategory ?? []).map((c) => c.amount));
  const maxMonth = Math.max(1, ...(data?.trend ?? []).map((m) => m.spent));

  return (
    <Screen
      header={
        <Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
          <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
          <Button small kind="secondary" title="Check Gmail" busy={syncing} onPress={() => void sync()} />
        </Row>
      }
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>Spends</H1>
      {!gmailOn ? (
        <Card edge={gold}>
          <Body>Connect Gmail to see spends. LifeOS reads only bank and card alert emails, keeps the amount, place and date, and never sends mail.</Body>
          <Button small title="Allow Gmail" onPress={() => void askGoogle("gmail").then((ok) => { setGmailOn(ok); if (ok) void sync(); })} />
        </Card>
      ) : null}

      <Row style={{ justifyContent: "space-between" }}>
        <Pressable onPress={() => { setMonth(shiftMonth(month, -1)); setFilter(null); }} hitSlop={12} accessibilityLabel="Previous month"><Feather name="chevron-left" size={24} color={t.ink} /></Pressable>
        <H3>{monthLabel(month)}</H3>
        <Pressable disabled={month >= thisMonth()} onPress={() => { setMonth(shiftMonth(month, 1)); setFilter(null); }} hitSlop={12} accessibilityLabel="Next month">
          <Feather name="chevron-right" size={24} color={month >= thisMonth() ? t.line : t.ink} />
        </Pressable>
      </Row>

      <Card edge={gold}>
        <Label>Spent</Label>
        <Big color={gold}>{rupees(data?.spent ?? 0)}</Big>
        <Muted>
          {data?.received ? `${rupees(data.received)} came in · ` : ""}
          {data?.lastSync ? `Checked ${ago(data.lastSync)}` : "Not checked yet"}
          {offline ? " · offline" : ""}
        </Muted>
        {data?.trend?.length ? (
          <Row gap={6} style={{ alignItems: "flex-end", height: 64, marginTop: 4 }}>
            {data.trend.map((m) => (
              <Pressable key={m.month} style={{ flex: 1, alignItems: "center", gap: 4 }} onPress={() => { setMonth(m.month); setFilter(null); }}
                accessibilityLabel={`${monthLabel(m.month)}: ${rupees(m.spent)}`}>
                <View style={{ width: "70%", height: Math.max(3, (m.spent / maxMonth) * 44), borderRadius: 4, backgroundColor: m.month === month ? gold : t.sunk }} />
                <Text style={{ fontFamily: font.body, fontSize: 11, color: m.month === month ? t.ink : t.muted }}>{monthLabel(m.month, true)}</Text>
              </Pressable>
            ))}
          </Row>
        ) : null}
      </Card>

      {note ? (
        <Card>
          <Row style={{ justifyContent: "space-between" }}>
            <Body style={{ flex: 1 }}>{note.text}</Body>
            {note.undo ? <Button small kind="ghost" title="Undo" onPress={() => { const u = note.undo!; setNote(null); void u().catch((e) => Alert.alert("Undo failed", String(e))); }} /> : null}
            <Pressable onPress={() => setNote(null)} hitSlop={10} accessibilityLabel="Dismiss"><Feather name="x" size={18} color={t.muted} /></Pressable>
          </Row>
        </Card>
      ) : null}

      {data?.byCategory?.length ? (
        <View style={{ gap: 8 }}>
          <H3>Where it went</H3>
          {data.byCategory.map((c) => (
            <Pressable key={c.category} onPress={() => setFilter(filter === c.category ? null : c.category)} accessibilityRole="button"
              accessibilityLabel={`${CATEGORY_META[c.category].label} ${rupees(c.amount)}`} style={{ gap: 4, opacity: filter && filter !== c.category ? 0.5 : 1 }}>
              <Row style={{ justifyContent: "space-between" }}>
                <Body>{CATEGORY_META[c.category].icon}  {CATEGORY_META[c.category].label}</Body>
                <Text style={{ fontFamily: font.mono, fontSize: 14, color: t.ink }}>{rupees(c.amount)}</Text>
              </Row>
              <View style={{ height: 6, borderRadius: 3, backgroundColor: t.sunk, overflow: "hidden" }}>
                <View style={{ width: `${(c.amount / maxCat) * 100}%`, height: 6, backgroundColor: gold }} />
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}

      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <H3>{filter ? CATEGORY_META[filter].label : "All transactions"}</H3>
        {filter ? <Button small kind="ghost" title="Show all" onPress={() => setFilter(null)} /> : null}
      </Row>
      {error ? <Muted>{error}</Muted> : null}
      {shown.length ? shown.map((s) => <SpendRow key={s.id} s={s} onPress={() => setEditing(s)} />) : (
        <Muted>{data ? "Nothing here yet. Tap Check Gmail to look for new bank emails." : "Loading…"}</Muted>
      )}
      <Muted style={{ marginTop: 8 }}>
        Read from alert emails of common Indian banks, cards and UPI apps (HDFC, ICICI, SBI, Axis, Kotak and more). Transfers and investments aren't counted as spending. Tap a spend to fix it.
      </Muted>

      <EditSpend spend={editing} onClose={() => setEditing(null)} onDone={(text, undo) => { setEditing(null); setNote({ text, undo }); }} />
    </Screen>
  );
}

function SpendRow({ s, onPress }: { s: Spend; onPress: () => void }) {
  const t = useTheme();
  const meta = CATEGORY_META[s.category];
  const counted = s.direction === "debit" && !NOT_SPENDING.includes(s.category);
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => ({
      flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.line, opacity: pressed ? 0.7 : 1,
    })}>
      <Text style={{ fontSize: 20, width: 28, textAlign: "center" }}>{meta.icon}</Text>
      <View style={{ flex: 1, gap: 2 }}>
        <Body numberOfLines={1}>{s.merchant ?? (s.direction === "credit" ? "Money in" : "Unknown place")}</Body>
        <Muted numberOfLines={1}>{shortDate(s.spent_at)} · {meta.label}{s.bank ? ` · ${s.bank}` : ""}{s.account ? ` ••${s.account}` : ""}</Muted>
      </View>
      <Text style={{ fontFamily: font.mono, fontSize: 15, color: s.direction === "credit" ? t.pillar.health : counted ? t.ink : t.muted }}>
        {s.direction === "credit" ? "+" : ""}{rupees(s.amount)}
      </Text>
    </Pressable>
  );
}

/** Fix a spend: category (remembered for the place unless "just this one"), amount, name, or remove it. */
function EditSpend({ spend, onClose, onDone }: {
  spend: Spend | null; onClose: () => void; onDone: (text: string, undo?: () => Promise<unknown>) => void;
}) {
  const [cat, setCat] = useState<SpendCategory | null>(null);
  const [justThis, setJustThis] = useState(false);
  const [amount, setAmount] = useState("");
  const [merchant, setMerchant] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);
  if (spend && spend.id !== lastId) {
    setLastId(spend.id); setCat(spend.category); setJustThis(false);
    setAmount(String(spend.amount)); setMerchant(spend.merchant ?? "");
  }
  if (!spend) return null;
  const s = spend;

  async function save() {
    setBusy(true);
    try {
      const n = Number(amount.replace(/[,₹\s]/g, ""));
      const b: Parameters<typeof spendsApi.edit>[1] = {};
      if (cat && cat !== s.category) { b.category = cat; b.justThis = justThis; }
      if (Number.isFinite(n) && n > 0 && n !== s.amount) b.amount = n;
      if (merchant.trim() !== (s.merchant ?? "")) b.merchant = merchant.trim() || null;
      if (!Object.keys(b).length) { onClose(); return; }
      const r = await spendsApi.edit(s.id, b);
      const label = CATEGORY_META[r.spend.category].label;
      const name = r.spend.merchant ?? "this spend";
      const text = b.category
        ? `${name} moved to ${label}.${r.alsoMoved ? ` ${r.alsoMoved} earlier one${r.alsoMoved > 1 ? "s" : ""} moved too.` : ""}${justThis ? "" : " Next time it lands there on its own."}`
        : `Saved ${name}.`;
      onDone(text, () => spendsApi.edit(s.id, {
        ...(b.category ? { category: s.category, justThis } : {}),
        ...(b.amount ? { amount: s.amount } : {}),
        ...(b.merchant !== undefined ? { merchant: s.merchant } : {}),
      }));
    } catch (e) {
      Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  async function remove() {
    setBusy(true);
    try {
      await spendsApi.remove(s.id);
      onDone(`Removed ${rupees(s.amount)}${s.merchant ? ` at ${s.merchant}` : ""}.`, () => spendsApi.restore(s.id));
    } catch (e) {
      Alert.alert("Couldn't remove it", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  return (
    <Sheet visible onClose={onClose} title={s.merchant ?? rupees(s.amount)}>
      <Muted>{shortDate(s.spent_at)}{s.bank ? ` · ${s.bank}` : ""}{s.account ? ` ••${s.account}` : ""}{s.parsed_by === "ai" ? " · read by AI" : ""}</Muted>
      {s.original_text ? (
        <View style={{ gap: 4 }}>
          <Label>From the email</Label>
          <Muted>{s.original_text}</Muted>
        </View>
      ) : null}
      <Label>Category</Label>
      <Row style={{ flexWrap: "wrap" }}>
        {SPEND_CATEGORIES.map((c) => <Chip key={c} label={`${CATEGORY_META[c].icon} ${CATEGORY_META[c].label}`} selected={cat === c} onPress={() => setCat(c)} />)}
      </Row>
      {cat !== s.category && s.merchant ? (
        <Row style={{ flexWrap: "wrap" }}>
          <Chip label={`Always for ${s.merchant}`} selected={!justThis} onPress={() => setJustThis(false)} />
          <Chip label="Just this one" selected={justThis} onPress={() => setJustThis(true)} />
        </Row>
      ) : null}
      <Field label="Amount (₹)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
      <Field label="Place" value={merchant} onChangeText={setMerchant} placeholder="Who you paid" />
      <Button title="Save" busy={busy} onPress={() => void save()} />
      <Button kind="ghost" title="Not a spend, remove it" disabled={busy} onPress={() => void remove()} />
      {s.direction === "credit" ? <Pill text="Money in, not counted as spending" /> : null}
    </Sheet>
  );
}

function shortDate(iso: string) {
  const d = new Date(iso);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${days[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]}`;
}

function ago(iso: string) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
