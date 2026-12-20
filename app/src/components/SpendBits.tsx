import Feather from "@expo/vector-icons/Feather";
import React, { useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import {
  CATEGORY_META, PAID_LABEL, PAID_VIA, SOURCE_LABEL, SPEND_CATEGORIES, counted, rupees, shortDate, spendsApi, whenLabel,
  type LogResult, type PaidVia, type Spend, type SpendCategory,
} from "../lib/spends";
import { font, useTheme } from "../lib/theme";
import { Body, Button, Chip, Field, Label, Muted, Row, Sheet } from "./ui";

type FeatherName = React.ComponentProps<typeof Feather>["name"];

export function CategoryIcon({ category, size = 18 }: { category: SpendCategory; size?: number }) {
  const t = useTheme();
  return (
    <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: t.sunk, alignItems: "center", justifyContent: "center" }}>
      <Feather name={(CATEGORY_META[category]?.icon ?? "circle") as FeatherName} size={size} color={t.pillar.wealth} />
    </View>
  );
}

/** One payment in a list: place, why, where it came from, amount. */
export function SpendRow({ s, sources, onPress, right }: { s: Spend; sources?: string[]; onPress: () => void; right?: React.ReactNode }) {
  const t = useTheme();
  const meta = CATEGORY_META[s.category] ?? CATEGORY_META.other;
  const counts = counted(s) > 0;
  const from = (sources ?? [s.source]).map((x) => SOURCE_LABEL[x] ?? x).filter((v, i, a) => a.indexOf(v) === i).join(" + ");
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => ({
      flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.line, opacity: pressed ? 0.7 : 1,
    })}>
      <CategoryIcon category={s.category} />
      <View style={{ flex: 1, gap: 2 }}>
        <Body numberOfLines={1}>{s.merchant ?? (s.direction === "credit" ? "Money in" : "Unknown place")}</Body>
        {s.reason ? <Muted numberOfLines={1} style={{ color: t.ink }}>“{s.reason}”</Muted> : null}
        <Muted numberOfLines={1}>{whenLabel(s)} · {meta.label} · {from}{s.my_share != null ? ` · your share ${rupees(s.my_share)}` : ""}</Muted>
        {right}
      </View>
      <Text style={{ fontFamily: font.mono, fontSize: 15, color: s.direction === "credit" ? t.pillar.health : counts ? t.ink : t.muted }}>
        {s.direction === "credit" ? "+" : ""}{rupees(s.amount)}
      </Text>
    </Pressable>
  );
}

const isoDay = (offset: number) => {
  const d = new Date(); d.setDate(d.getDate() - offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The + button: amount, what for and why. Magnus matches it with the bank email when that arrives. */
export function LogSpendSheet({ visible, onClose, onDone }: {
  visible: boolean; onClose: () => void; onDone: (r: LogResult) => void;
}) {
  const [amount, setAmount] = useState("");
  const [merchant, setMerchant] = useState("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [cat, setCat] = useState<SpendCategory | null>(null);
  const [via, setVia] = useState<PaidVia | null>(null);
  const [day, setDay] = useState(0);
  const [split, setSplit] = useState(false);
  const [share, setShare] = useState("");
  const [splitWith, setSplitWith] = useState("");
  const [busy, setBusy] = useState(false);

  function reset() { setAmount(""); setMerchant(""); setReason(""); setNotes(""); setCat(null); setVia(null); setDay(0); setSplit(false); setShare(""); setSplitWith(""); }

  async function save() {
    const n = Number(amount.replace(/[,₹\s]/g, ""));
    if (!Number.isFinite(n) || n <= 0) { Alert.alert("How much?", "Type the amount in rupees."); return; }
    const myShare = split ? Number(share.replace(/[,₹\s]/g, "")) : NaN;
    setBusy(true);
    try {
      const r = await spendsApi.log({
        amount: n, merchant: merchant.trim() || null, reason: reason.trim() || null, notes: notes.trim() || null, category: cat,
        paidVia: via, spentOn: isoDay(day), myShare: Number.isFinite(myShare) ? myShare : null, splitWith: split ? splitWith.trim() || null : null,
      });
      reset();
      onDone(r);
    } catch (e) {
      Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }

  return (
    <Sheet visible={visible} onClose={onClose} title="Log a spend">
      <Field label="Amount (₹)" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="450" autoFocus />
      <Field label="What for" value={merchant} onChangeText={setMerchant} placeholder="Chai, Swiggy, auto…" />
      <Field label="Why (optional)" value={reason} onChangeText={setReason} placeholder="Team lunch, Maa's birthday…" />
      <Label>When</Label>
      <Row style={{ flexWrap: "wrap" }}>
        {["Today", "Yesterday", "2 days ago"].map((l, i) => <Chip key={l} label={l} selected={day === i} onPress={() => setDay(i)} />)}
      </Row>
      <Label>Paid by</Label>
      <Row style={{ flexWrap: "wrap" }}>
        {PAID_VIA.map((p) => <Chip key={p} label={PAID_LABEL[p]} selected={via === p} onPress={() => setVia(via === p ? null : p)} />)}
      </Row>
      <Label>Category (Magnus picks if you skip)</Label>
      <Row style={{ flexWrap: "wrap" }}>
        {SPEND_CATEGORIES.map((c) => <Chip key={c} label={CATEGORY_META[c].label} selected={cat === c} onPress={() => setCat(cat === c ? null : c)} />)}
      </Row>
      <Row style={{ flexWrap: "wrap" }}>
        <Chip label="Split with someone" selected={split} onPress={() => setSplit(!split)} />
      </Row>
      {split ? (
        <>
          <Field label="My share (₹)" value={share} onChangeText={setShare} keyboardType="decimal-pad" />
          <Field label="With" value={splitWith} onChangeText={setSplitWith} placeholder="Rahul, Priya" />
        </>
      ) : null}
      <Field label="Notes (optional)" value={notes} onChangeText={setNotes} multiline />
      <Button title="Save" busy={busy} onPress={() => void save()} />
      <Muted>If your bank emails about it later, Magnus joins the two so it counts once.</Muted>
    </Sheet>
  );
}

/** What happened to a logged spend, said plainly. */
export function logOutcomeText(r: LogResult): string {
  const name = r.spend.merchant ?? rupees(r.spend.amount);
  if (r.outcome === "merged") return `Matched with the bank's ${rupees(r.spend.amount)} for ${name}. Counted once.`;
  if (r.outcome === "possible_duplicate") return `Saved ${name}, but it may be the same as an earlier payment. Have a look.`;
  return `Saved ${rupees(r.spend.amount)} for ${name}.`;
}

export function LinkText({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={8} accessibilityRole="button">
      <Text style={{ fontFamily: font.bodySemi, fontSize: 14, color: t.ink, opacity: disabled ? 0.5 : 1 }}>{label}</Text>
    </Pressable>
  );
}
