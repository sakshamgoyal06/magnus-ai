import { router } from "expo-router";
import React, { useMemo, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { Icon } from "../components/Icon";
import { CategoryIcon, LinkText } from "../components/SpendBits";
import { BackBar, Big, Body, Button, Card, Chip, Field, H1, Label, Muted, Row, Screen } from "../components/ui";
import { useCached } from "../lib/hooks";
import { rupees } from "../lib/money";
import {
  CATEGORY_META, SPEND_CATEGORIES, spendsApi, whenLabel, type RuleUndo, type Spend, type SpendCategory, type UnknownGroup, type UnknownList,
} from "../lib/spends";
import { font, tabular, useTheme } from "../lib/theme";

/** The categories a sorting answer can be (Transfers and Other have their own buttons). */
const PICKS = SPEND_CATEGORIES.filter((c) => c !== "other" && c !== "transfers");
type Answer = { category: SpendCategory } | { notSpending: true } | { remove: true };
type Done = { text: string; undo: () => Promise<unknown> };

/** Put back exactly what a sort changed: categories, the payee's rule, removed spends. */
function undoFor(r: { before: { id: string; category: SpendCategory; deleted: boolean }[]; ruleUndo?: RuleUndo }, removed: boolean) {
  return async () => {
    for (const [i, b] of r.before.entries()) {
      if (removed) { if (!b.deleted) await spendsApi.restore(b.id); continue; }
      await spendsApi.edit(b.id, { category: b.category, justThis: true, ...(i === 0 && r.ruleUndo ? { restoreRule: r.ruleUndo } : {}) });
    }
  };
}

/**
 * Sort unknowns: spends with no category yet. By payee (most frequent first) one answer files a whole
 * group and teaches the payee; one by one walks the rest. "Let Claude sort these" reads the bank emails
 * and files what it's sure of.
 */
export default function SortUnknowns() {
  const t = useTheme();
  const { data, loading, refresh } = useCached<UnknownList>("money.unknown", () => spendsApi.unknown(), ["spends"]);
  const [mode, setMode] = useState<"payee" | "one">("payee");
  const [open, setOpen] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [claude, setClaude] = useState(false);
  const groups = data?.groups ?? [];

  async function file(ids: string[], a: Answer, extra: { essential?: boolean | null; reason?: string | null; always: boolean }, label: string) {
    try {
      const r = await spendsApi.sort({ ids, ...a, ...extra });
      setDone({ text: label, undo: undoFor(r, "remove" in a) });
      setOpen(null);
      await refresh();
    } catch (e) { Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
  }

  async function askClaude() {
    setClaude(true);
    try {
      const r = await spendsApi.claudeSort();
      const bits = [r.filed ? `filed ${r.filed}` : null, r.removed ? `removed ${r.removed} that weren't payments` : null,
        r.added ? `read ${r.added} new from emails` : null, r.suggested ? `left ${r.suggested} with a guess for you` : null].filter(Boolean);
      Alert.alert("Claude sorted", bits.length ? `Claude ${bits.join(", ")}.` : "Nothing Claude could add.");
      await refresh();
    } catch (e) { Alert.alert("Claude couldn't sort", e instanceof Error ? e.message : String(e)); }
    finally { setClaude(false); }
  }

  return (
    <Screen
      header={<BackBar />}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>Sort unknowns</H1>
      <Muted>{data ? (data.total ? `${data.total} spend${data.total > 1 ? "s" : ""} from ${groups.length} payee${groups.length > 1 ? "s" : ""}. Each answer is remembered, so the same payee files itself next time.` : "All sorted. Nothing unknown.") : "Loading…"}</Muted>

      {done ? (
        <Card>
          <Body>{done.text}</Body>
          <Row gap={16}>
            <LinkText label="Undo" onPress={() => { const u = done.undo; setDone(null); void u().then(refresh).catch((e) => Alert.alert("Undo failed", String(e))); }} />
            <LinkText label="Dismiss" onPress={() => setDone(null)} />
          </Row>
        </Card>
      ) : null}

      {data && (data.total || data.unread) ? (
        <Card>
          <Body>Don't want to do it by hand? Claude reads each bank email, files the ones it's sure about, and leaves its guess on the rest.</Body>
          {data.unread ? <Muted>{data.unread} bank email{data.unread > 1 ? "s" : ""} the code couldn't read will be read too.</Muted> : null}
          <Button icon="broom" title={claude ? "Claude is reading…" : "Let Claude sort these"} busy={claude} disabled={claude} onPress={() => void askClaude()} />
        </Card>
      ) : null}

      {groups.length ? (
        <Row>
          <Chip icon="storefront" label="By payee" selected={mode === "payee"} onPress={() => setMode("payee")} />
          <Chip icon="cards-three" label="One by one" selected={mode === "one"} onPress={() => setMode("one")} />
        </Row>
      ) : null}

      {mode === "payee" ? groups.map((g) => {
        const id = g.key ?? g.spends[0]!.id;
        return open === id ? (
          <GroupSorter key={id} g={g} onCancel={() => setOpen(null)} onFile={file} />
        ) : (
          <Card key={id} onPress={() => setOpen(id)}>
            <Row gap={12}>
              <CategoryIcon category={g.suggestion?.category ?? "other"} />
              <Body numberOfLines={1} style={{ flex: 1 }}>{g.merchant ?? "No payee name"}</Body>
              <Text style={{ fontFamily: font.mono, ...tabular, color: t.ink }}>{rupees(g.amount)}</Text>
            </Row>
            <Muted>{g.count > 1 ? `${g.count} spends · last ${whenLabel(g.spends[0]!)}` : whenLabel(g.spends[0]!)}{g.suggestion ? ` · Claude thinks ${label(g.suggestion.category)}` : ""}</Muted>
          </Card>
        );
      }) : <OneByOne groups={groups} onFile={file} />}
    </Screen>
  );
}

const label = (c: SpendCategory) => (c === "transfers" ? "not spending" : CATEGORY_META[c]?.label ?? c);

type FileFn = (ids: string[], a: Answer, extra: { essential?: boolean | null; reason?: string | null; always: boolean }, label: string) => Promise<void>;

/** "Always for <payee>", on by default and clearly marked; "Just this one" is the opt-out. */
function AlwaysBox({ merchant, on, onChange }: { merchant: string; on: boolean; onChange: (on: boolean) => void }) {
  const t = useTheme();
  return (
    <View style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: t.sunk }}>
      <Row gap={8}>
        <Icon name={on ? "check-circle" : "circle"} size={18} color={on ? t.action : t.muted} />
        <Body style={{ flex: 1 }}>{on ? `Every spend at ${merchant} files here from now on` : "Only these spends"}</Body>
      </Row>
      <Row style={{ flexWrap: "wrap" }}>
        <Chip label={`Always for ${merchant}`} selected={on} onPress={() => onChange(true)} />
        <Chip label="Just this one" selected={!on} onPress={() => onChange(false)} />
      </Row>
    </View>
  );
}

function CategoryChips({ value, suggestion, onPick }: { value: SpendCategory | null; suggestion: SpendCategory | null; onPick: (c: SpendCategory) => void }) {
  const order = suggestion && suggestion !== "transfers" ? [suggestion, ...PICKS.filter((c) => c !== suggestion)] : PICKS;
  return (
    <Row style={{ flexWrap: "wrap" }}>
      {order.map((c) => <Chip key={c} icon={CATEGORY_META[c].icon} label={c === suggestion ? `${CATEGORY_META[c].label}, Claude's guess` : CATEGORY_META[c].label} selected={value === c} onPress={() => onPick(c)} />)}
    </Row>
  );
}

/** One payee's unknowns: one answer (category, need or want, a note) for all the ticked ones. */
function GroupSorter({ g, onCancel, onFile }: { g: UnknownGroup; onCancel: () => void; onFile: FileFn }) {
  const t = useTheme();
  const sugg = g.suggestion?.category ?? null;
  const [category, setCategory] = useState<SpendCategory | null>(sugg && sugg !== "transfers" ? sugg : null);
  const [essential, setEssential] = useState<boolean | null>(null);
  const [reason, setReason] = useState("");
  const [always, setAlways] = useState(true);
  const [ticked, setTicked] = useState<Set<string>>(new Set(g.spends.map((s) => s.id)));
  const [busy, setBusy] = useState(false);
  const ids = g.spends.map((s) => s.id).filter((id) => ticked.has(id));
  const who = g.merchant ?? "this payee";
  const go = async (a: Answer, text: string) => {
    setBusy(true);
    try { await onFile(ids, a, { essential, reason: reason.trim() || null, always: always && !!g.merchant }, text); } finally { setBusy(false); }
  };
  return (
    <Card>
      <Row style={{ justifyContent: "space-between" }}>
        <Body style={{ flex: 1 }} numberOfLines={1}>{who}</Body>
        <LinkText label="Close" onPress={onCancel} />
      </Row>
      {g.suggestion ? <Muted>Claude thinks {label(g.suggestion.category)}: {g.suggestion.reason}</Muted> : null}
      <Label>What was it</Label>
      <CategoryChips value={category} suggestion={sugg} onPick={setCategory} />
      <Row style={{ flexWrap: "wrap" }}>
        <Chip icon="arrows-left-right" label="Own account / card bill" onPress={() => void go({ notSpending: true }, `${ids.length} at ${who} marked as not spending.`)} />
        <Chip icon="x-circle" label="Not a real payment" onPress={() => void go({ remove: true }, `${ids.length} removed.`)} />
      </Row>
      <Label>Need or want</Label>
      <Row>
        <Chip icon="anchor-simple" label="Need" selected={essential === true} onPress={() => setEssential(essential === true ? null : true)} />
        <Chip icon="gift" label="Want" selected={essential === false} onPress={() => setEssential(essential === false ? null : false)} />
      </Row>
      <Field value={reason} onChangeText={setReason} placeholder="What was it for? (optional)" />
      {g.merchant ? <AlwaysBox merchant={g.merchant} on={always} onChange={setAlways} /> : null}
      {g.spends.length > 1 ? (
        <View style={{ gap: 2 }}>
          <Label>Spends ({ids.length} of {g.spends.length})</Label>
          {g.spends.map((s) => (
            <Pressable key={s.id} onPress={() => { const n = new Set(ticked); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); setTicked(n); }}>
              <Row gap={8} style={{ paddingVertical: 4 }}>
                <Icon name={ticked.has(s.id) ? "list-checks" : "stop"} size={18} color={ticked.has(s.id) ? t.action : t.muted} />
                <Muted style={{ flex: 1 }}>{whenLabel(s)}</Muted>
                <Text style={{ fontFamily: font.mono, ...tabular, color: t.ink }}>{rupees(s.amount)}</Text>
              </Row>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Button title={category ? `File ${ids.length > 1 ? `${ids.length} spends` : "it"} as ${CATEGORY_META[category].label}` : "Pick a category"}
        disabled={!category || !ids.length || busy} busy={busy}
        onPress={() => category && void go({ category }, `${ids.length > 1 ? `${ids.length} spends` : "1 spend"} at ${who} filed as ${CATEGORY_META[category].label}.`)} />
    </Card>
  );
}

/** Every unknown, one card at a time. A tap files it and moves on. */
function OneByOne({ groups, onFile }: { groups: UnknownGroup[]; onFile: FileFn }) {
  const t = useTheme();
  const all = useMemo(() => groups.flatMap((g) => g.spends.map((s) => ({ s, g }))), [groups]);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [always, setAlways] = useState(true);
  const [busy, setBusy] = useState(false);
  const [total] = useState(all.length);
  const queue = all.filter((x) => !skipped.has(x.s.id));
  const cur = queue[0];
  if (!cur) return <Muted>{all.length ? "You skipped the rest. Pull down to see them again." : "Nothing left to sort."}</Muted>;
  const s: Spend = cur.s;
  const sugg = cur.g.suggestion?.category ?? null;
  const go = async (a: Answer, text: string) => {
    setBusy(true);
    try { await onFile([s.id], a, { always: always && !!s.merchant }, text); setAlways(true); } finally { setBusy(false); }
  };
  const doneCount = Math.max(0, total - queue.length);
  return (
    <View style={{ gap: 12, opacity: busy ? 0.6 : 1 }}>
      <View style={{ gap: 4 }}>
        <Muted>{doneCount + 1} of {total}</Muted>
        <View style={{ height: 4, borderRadius: 2, backgroundColor: t.sunk }}>
          <View style={{ width: `${(doneCount / Math.max(1, total)) * 100}%`, height: 4, borderRadius: 2, backgroundColor: t.pillar.wealth }} />
        </View>
      </View>
      <Card>
        <Big color={t.pillar.wealth}>{rupees(s.amount)}</Big>
        <Body>{s.merchant ?? "No payee name"}</Body>
        <Muted>{whenLabel(s)}{s.bank ? ` · ${s.bank}` : ""}{s.account ? ` ••${s.account}` : ""}</Muted>
        {s.original_text ? <Muted numberOfLines={4}>{s.original_text}</Muted> : null}
        <LinkText label="Open the spend" onPress={() => router.push(`/spend/${s.id}`)} />
        {cur.g.suggestion ? <Muted>Claude thinks {label(cur.g.suggestion.category)}: {cur.g.suggestion.reason}</Muted> : null}
      </Card>
      <CategoryChips value={null} suggestion={sugg} onPick={(c) => void go({ category: c }, `Filed as ${CATEGORY_META[c].label}.`)} />
      <Row style={{ flexWrap: "wrap" }}>
        <Chip icon="arrows-left-right" label="Own account / card bill" onPress={() => void go({ notSpending: true }, "Marked as not spending.")} />
        <Chip icon="x-circle" label="Not a real payment" onPress={() => void go({ remove: true }, "Removed.")} />
        <Chip label="Skip" onPress={() => setSkipped(new Set(skipped).add(s.id))} />
      </Row>
      {s.merchant ? <AlwaysBox merchant={s.merchant} on={always} onChange={setAlways} /> : null}
    </View>
  );
}
