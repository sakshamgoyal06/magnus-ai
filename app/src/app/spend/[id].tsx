import { router, useLocalSearchParams } from "expo-router";
import React, { useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, View } from "react-native";
import { Icon } from "../../components/Icon";
import { CategoryIcon, LinkText } from "../../components/SpendBits";
import { BackBar, Big, Body, Button, Card, Chip, Divider, Field, H2, Label, Muted, Row, Screen } from "../../components/ui";
import { useCached } from "../../lib/hooks";
import {
  CATEGORY_META, clock, ESSENTIAL, PAID_LABEL, PAID_VIA, SOURCE_LABEL, SPEND_CATEGORIES, rupees, shortDate, spendsApi,
  type PaidVia, type RuleUndo, type Spend, type SpendCategory, type SpendDetail, type SpendPatch,
} from "../../lib/spends";
import { emit } from "../../lib/bus";
import { saveText, withWaitingText } from "../../lib/sync";
import { useTheme } from "../../lib/theme";
import { useAutosave } from "../../lib/useAutosave";

const KIND_LABEL: Record<string, string> = {
  refund: "Refund", reversal: "Reversed", transfer: "Transfer, not spending", cash_withdrawal: "Cash taken out",
  wallet_load: "Wallet top-up, not spending", income: "Money in", settlement: "Paid back to you",
};

/** One payment: why, notes, category, split, and every place it was seen (chat, Gmail). */
export default function SpendScreen() {
  const t = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, setData, loading, refresh, error } = useCached<SpendDetail>(`money.spend.${id}`, () => spendsApi.detail(id), ["spends"]);
  const [note, setNote] = useState<{ text: string; undo?: () => Promise<unknown> } | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/v1/spends/${id}`;
  const s = useMemo(() => (data?.spend ? withWaitingText(path, data.spend) : undefined), [data, path]);
  /** Why and Notes save themselves. */
  const saveWords = (p: Pick<SpendPatch, "reason" | "notes">) => {
    setData((d) => (d ? { ...d, spend: { ...d.spend, ...p } } : d));
    return saveText(path, { ...p, reviewed: true });
  };

  async function run(text: string, fn: () => Promise<unknown>, undo?: () => Promise<unknown>) {
    setBusy(true);
    try { await fn(); setNote({ text, undo }); await refresh(); }
    catch (e) { Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  /** Save a change, with Undo putting back exactly what was there. */
  function save(p: SpendPatch, text: string) {
    if (!s) return;
    const back: SpendPatch = {};
    for (const k of Object.keys(p) as (keyof SpendPatch)[]) {
      if (k === "justThis") back.justThis = p.justThis;
      else if (k === "settled") back.settled = !s.settled_at;
      else if (k === "reviewed" || k === "saidOther" || k === "spentOn") continue;
      else (back as Record<string, unknown>)[k] = (s as unknown as Record<string, unknown>)[k];
    }
    void run(text, () => spendsApi.edit(s.id, p), () => spendsApi.edit(s.id, back));
  }

  /**
   * A new category counts for every spend at this merchant by default (the usual case). "Just this one"
   * takes that back; Undo puts this spend, the rule and the other spends back as they were.
   */
  const [always, setAlways] = useState<{ spendId: string; category: SpendCategory; undo: RuleUndo | null; on: boolean } | null>(null);
  function pickCategory(c: SpendCategory) {
    if (!s) return;
    const old = s.category;
    const label = CATEGORY_META[c].label;
    if (!s.merchant) { save({ category: c, justThis: true, saidOther: c === "other" }, `Moved to ${label}.`); return; }
    let undo: RuleUndo | null = null;
    void run(`Moved to ${label}. ${s.merchant} goes there from now on.`, async () => {
      const r = await spendsApi.edit(s.id, { category: c, saidOther: c === "other" });
      undo = r.ruleUndo ?? null;
      setAlways({ spendId: s.id, category: c, undo, on: true });
    }, () => {
      setAlways(null);
      return spendsApi.edit(s.id, { category: old, justThis: true, ...(undo ? { restoreRule: undo } : {}) });
    });
  }
  function setAlwaysOn(on: boolean) {
    if (!s || !always || always.on === on) return;
    const label = CATEGORY_META[always.category].label;
    if (!on) {
      const undo = always.undo;
      void run(`Only this one moved to ${label}.`, async () => {
        if (undo) await spendsApi.edit(s.id, { restoreRule: undo });
        setAlways({ ...always, on: false });
      });
    } else {
      void run(`${s.merchant} goes to ${label} from now on.`, async () => {
        const r = await spendsApi.edit(s.id, { category: always.category, saidOther: always.category === "other" });
        setAlways({ ...always, undo: r.ruleUndo ?? null, on: true });
      });
    }
  }

  if (!s || !data) {
    return (
      <Screen header={<BackBar />}>
        <Muted>{error ?? (loading ? "Loading…" : "Not found.")}</Muted>
      </Screen>
    );
  }
  const essential = s.essential ?? ESSENTIAL.includes(s.category);
  const gone = !!s.deleted_at;

  return (
    <Screen header={<BackBar />} refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <Row gap={12}>
        <CategoryIcon category={s.category} size={22} />
        <View style={{ flex: 1 }}>
          <H2>{s.merchant ?? (s.direction === "credit" ? "Money in" : "Unknown place")}</H2>
          <Muted>{shortDate(s.spent_at)}{s.time_precision === "exact" ? ` · ${new Date(s.spent_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}{s.bank ? ` · ${s.bank}` : ""}{s.account ? ` ••${s.account}` : ""}{s.paid_via ? ` · ${PAID_LABEL[s.paid_via]}` : ""}</Muted>
        </View>
      </Row>
      <Big style={{ textDecorationLine: gone || s.status === "void" ? "line-through" : "none" }}>
        {s.direction === "credit" ? "+" : ""}{rupees(s.amount)}
      </Big>
      {s.my_share != null ? <Muted>Your share {rupees(s.my_share)}{s.split_with ? ` · split with ${s.split_with}` : ""}{s.settled_at ? " · settled" : ""}</Muted> : null}
      {KIND_LABEL[s.kind] ? <Muted>{KIND_LABEL[s.kind]}</Muted> : null}
      {gone ? <Muted>Removed. It no longer counts.</Muted> : null}
      {s.status === "void" ? <Muted>Reversed by the bank. It no longer counts.</Muted> : null}

      {note ? (
        <Card>
          <Body>{note.text}</Body>
          <Row gap={16}>
            {note.undo ? <LinkText label="Undo" onPress={() => { const u = note.undo!; setNote(null); void u().then(refresh).catch((e) => Alert.alert("Undo failed", String(e))); }} /> : null}
            <LinkText label="OK" onPress={() => setNote(null)} />
          </Row>
        </Card>
      ) : null}

      {s.status === "possible_duplicate" && data.duplicateOf ? (
        <Card>
          <Body>Is this the same payment as {rupees(data.duplicateOf.amount)}{data.duplicateOf.merchant ? ` at ${data.duplicateOf.merchant}` : ""} on {shortDate(data.duplicateOf.spent_at)}?</Body>
          <Row gap={8}>
            <Button small title="Same, count once" busy={busy} onPress={() => void run("Joined. Counted once.", () => spendsApi.merge(s.id, data.duplicateOf!.id))} />
            <Button small kind="secondary" title="Different" disabled={busy} onPress={() => void run("Kept as two payments.", () => spendsApi.separate(s.id))} />
          </Row>
        </Card>
      ) : null}

      <WhyCard s={s} busy={busy} onSave={save} onWords={saveWords} />

      <Card>
        <Label>Category</Label>
        <CategoryPicker s={s} busy={busy} always={always?.spendId === s.id && always.category === s.category ? always.on : null}
          onPick={pickCategory} onAlways={setAlwaysOn} />
        <Label>Is it a need?</Label>
        <Row style={{ flexWrap: "wrap" }}>
          <Chip icon="anchor-simple" label="Need" selected={essential} onPress={() => save({ essential: true }, "Counted in what a month needs.")} />
          <Chip icon="gift" label="Want" selected={!essential} onPress={() => save({ essential: false }, "Counted as a want.")} />
        </Row>
        <Label>Paid by</Label>
        <Row style={{ flexWrap: "wrap" }}>
          {PAID_VIA.map((p: PaidVia) => <Chip key={p} label={PAID_LABEL[p]} selected={s.paid_via === p} onPress={() => save({ paid_via: s.paid_via === p ? null : p }, "Saved.")} />)}
        </Row>
      </Card>

      <SplitCard s={s} onSave={save} />

      <Card>
        <Label>Seen in</Label>
        {data.evidence.length ? data.evidence.map((e, i) => (
          <View key={e.id} style={{ gap: 4 }}>
            {i ? <Divider /> : null}
            <Row style={{ justifyContent: "space-between" }}>
              <Body style={{ flex: 1 }}>{SOURCE_LABEL[e.source] ?? e.source}{e.sender ? ` · ${e.sender}` : ""}</Body>
              <Muted>{rupees(e.amount)}</Muted>
            </Row>
            <Muted>{e.source === "gmail" && new Date(e.at).getTime() !== new Date(s.spent_at).getTime() ? `Email came ${shortDate(e.at)}, ${clock(e.at)}` : shortDate(e.at)}{e.account ? ` · ••${e.account}` : ""}{e.parsed_by === "ai" ? " · read by AI" : ""}{e.match && e.match !== "new" ? ` · matched by ${e.match.replace(/_/g, " ")}` : ""}</Muted>
            {e.excerpt ? <Muted numberOfLines={3} style={{ fontStyle: "italic" }}>“{e.excerpt}”</Muted> : null}
            <Row gap={16}>
              {e.gmail_id ? <LinkText label="Show the email" onPress={() => router.push(`/spend-email/${e.id}`)} /> : null}
              {data.evidence.length > 1 ? <LinkText label="Not the same payment" disabled={busy} onPress={() => void run("Split out as its own payment.", () => spendsApi.detach(e.id))} /> : null}
            </Row>
          </View>
        )) : <Muted>Added by hand.</Muted>}
      </Card>

      {data.refundOf ? <Card onPress={() => router.push(`/spend/${data.refundOf!.id}`)}><Body>Refund for {rupees(data.refundOf.amount)}{data.refundOf.merchant ? ` at ${data.refundOf.merchant}` : ""}, {shortDate(data.refundOf.spent_at)}</Body></Card> : null}
      {data.refunds.map((r: Spend) => (
        <Card key={r.id} onPress={() => router.push(`/spend/${r.id}`)}><Body>Refunded {rupees(r.amount)} on {shortDate(r.spent_at)}</Body></Card>
      ))}

      {gone
        ? <Button kind="secondary" title="Bring it back" busy={busy} onPress={() => void run("Back in your spends.", () => spendsApi.restore(s.id), () => spendsApi.remove(s.id))} />
        : <Button kind="ghost" icon="trash" title="Not a spend, remove it" busy={busy} onPress={() => void run(`Removed ${rupees(s.amount)}.`, () => spendsApi.remove(s.id), () => spendsApi.restore(s.id))} />}
    </Screen>
  );
}

function WhyCard({ s, busy, onSave, onWords }: {
  s: Spend; busy: boolean; onSave: (p: SpendPatch, text: string) => void; onWords: (p: Pick<SpendPatch, "reason" | "notes">) => unknown;
}) {
  const words = useAutosave({ reason: s.reason ?? "", notes: s.notes ?? "" }, (w) => onWords({
    ...(w.reason !== undefined ? { reason: w.reason.trim() || null } : {}), ...(w.notes !== undefined ? { notes: w.notes.trim() || null } : {}),
  }), () => emit("spends"));
  // The place and the amount keep a Save button: half a number, saved, would change the month's total.
  const [amount, setAmount] = useState(String(s.amount));
  const [merchant, setMerchant] = useState(s.merchant ?? "");
  const [seen, setSeen] = useState({ amount: s.amount, merchant: s.merchant });
  if (seen.amount !== s.amount || seen.merchant !== s.merchant) {
    setSeen({ amount: s.amount, merchant: s.merchant }); setAmount(String(s.amount)); setMerchant(s.merchant ?? "");
  }
  const n = Number(amount.replace(/[,₹\s]/g, ""));
  const p: SpendPatch = {};
  if (merchant.trim() !== (s.merchant ?? "")) p.merchant = merchant.trim() || null;
  if (Number.isFinite(n) && n > 0 && n !== s.amount) p.amount = n;
  const dirty = Object.keys(p).length > 0;
  return (
    <Card>
      <Label>Why</Label>
      {s.reason_by === "magnus" ? <Muted>Magnus guessed this. Change it if it's wrong.</Muted> : null}
      <Field {...words.box("reason")} maxLength={300} placeholder="What was it for?" />
      <Field label="Notes" {...words.box("notes")} maxLength={1000} multiline placeholder="Anything to remember" hint={words.hint} />
      <Field label="Place" value={merchant} onChangeText={setMerchant} />
      <Field label="Amount (₹)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad"
        hint={s.source === "gmail" ? "From the bank. Change it only if the bank got it wrong." : undefined} />
      {dirty ? <Button title="Save" busy={busy} onPress={() => onSave({ ...p, reviewed: true }, "Saved.")} /> : null}
    </Card>
  );
}

function CategoryPicker({ s, busy, always, onPick, onAlways }: {
  s: Spend; busy: boolean; always: boolean | null; onPick: (c: SpendCategory) => void; onAlways: (on: boolean) => void;
}) {
  const t = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <Row style={{ flexWrap: "wrap" }}>
        {SPEND_CATEGORIES.map((c) => <Chip key={c} icon={CATEGORY_META[c].icon} label={CATEGORY_META[c].label} selected={s.category === c}
          onPress={() => { if (c !== s.category && !busy) onPick(c); }} />)}
      </Row>
      {always !== null && s.merchant ? (
        <View style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: t.sunk }}>
          <Row gap={8} style={{ alignItems: "center" }}>
            <Icon name={always ? "check-circle" : "circle"} size={22} color={always ? t.ink : t.muted} />
            <Body style={{ flex: 1 }}>
              {always ? `Every spend at ${s.merchant} goes to ${CATEGORY_META[s.category].label}` : `Only this spend moved to ${CATEGORY_META[s.category].label}`}
            </Body>
          </Row>
          <Row style={{ flexWrap: "wrap" }}>
            <Chip label={`Always for ${s.merchant}`} selected={always} onPress={() => onAlways(true)} />
            <Chip label="Just this one" selected={!always} onPress={() => onAlways(false)} />
          </Row>
        </View>
      ) : null}
    </View>
  );
}

function SplitCard({ s, onSave }: { s: Spend; onSave: (p: SpendPatch, text: string) => void }) {
  const [open, setOpen] = useState(s.my_share != null);
  const [share, setShare] = useState(s.my_share != null ? String(s.my_share) : "");
  const [withWho, setWithWho] = useState(s.split_with ?? "");
  if (s.direction === "credit") return null;
  const n = Number(share.replace(/[,₹\s]/g, ""));
  return (
    <Card>
      <Row style={{ justifyContent: "space-between" }}>
        <Label>Split</Label>
        {!open ? <LinkText label="Split this" onPress={() => setOpen(true)} /> : null}
      </Row>
      {open ? (
        <>
          <Field label="My share (₹)" value={share} onChangeText={setShare} keyboardType="decimal-pad" hint={`Only your share counts toward the month.`} />
          <Field label="With" value={withWho} onChangeText={setWithWho} placeholder="Rahul, Priya" />
          <Row gap={8} style={{ flexWrap: "wrap" }}>
            <Button small title="Save split" disabled={!Number.isFinite(n) || n < 0 || n > s.amount}
              onPress={() => onSave({ my_share: n, split_with: withWho.trim() || null }, `Counting your ${rupees(n)} share.`)} />
            {s.my_share != null ? <Button small kind="secondary" title={s.settled_at ? "Not settled" : "They paid me back"} onPress={() => onSave({ settled: !s.settled_at }, s.settled_at ? "Marked not settled." : "Marked settled.")} /> : null}
            {s.my_share != null ? <Button small kind="ghost" title="Not split" onPress={() => { setOpen(false); onSave({ my_share: null, split_with: null }, "Counting the whole amount."); }} /> : null}
          </Row>
        </>
      ) : <Muted>Paid for others too? Only your share will count.</Muted>}
    </Card>
  );
}
