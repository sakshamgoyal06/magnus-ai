import { router } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import type { IconName } from "../../components/Icon";
import { ItemRow } from "../../components/ItemRow";
import { Body, Button, Chip, Divider, Field, H1, Mono, Muted, Panel, Row, Screen, Sheet } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { api } from "../../lib/api";
import { useTopic } from "../../lib/bus";
import { cachedItems } from "../../lib/db";
import { useCached } from "../../lib/hooks";
import { font, useTheme } from "../../lib/theme";
import { listMeta, rememberLists, TEMPLATE_TONE } from "../../lib/lists";
import { emit } from "../../lib/bus";
import { LISTS, type Item, type ListTemplate } from "../../lib/types";

type Summary = Awaited<ReturnType<typeof api.lists>>;
/** Things you keep that aren't lists: who's who, moments from chat, and notes. */
const KEPT: [string, "/mind" | "/people" | "/moments" | "/kind/notes"][] = [
  ["On my mind", "/mind"], ["People", "/people"], ["Moments", "/moments"], ["Notes", "/kind/notes"],
];
/** Lists that are for the same kind of moment sit together, so you look in one place and not through all of them. */
const GROUPS: { template: ListTemplate; title: string }[] = [
  { template: "media", title: "Watch, read, hear" },
  { template: "place", title: "Go and eat" },
  { template: "shopping", title: "Buy" },
  { template: "checklist", title: "Checklists" },
  { template: "notes", title: "Ideas and writing" },
];
const TEMPLATES: [ListTemplate, string, IconName][] = [
  ["media", "Things to watch, read or hear", "play"], ["place", "Places to go", "map-pin"], ["shopping", "Things to buy", "shopping-cart"],
  ["checklist", "Steps to tick off", "list-checks"], ["notes", "Anything else", "note"],
];

export default function Lists() {
  const { data, loading, refresh } = useCached<Summary>("lists.all", () => api.lists(), ["items", "lists"]);
  useTopic("items");
  useTopic("lists");
  useEffect(() => { if (data?.lists) rememberLists(data.lists); }, [data]);
  const [freeOpen, setFreeOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const local = cachedItems();
  // Before the first fetch (or offline on an old cache) show the starter lists. After it, an empty
  // starter list stays out of the way until something lands on it; lists you made always show.
  const live = data?.lists ? data.lists.filter((l) => !l.archived_at) : null;
  const slugs = live ? live.filter((l) => !l.starter || l.want || l.doing || l.done_this_year).map((l) => l.slug) : [...LISTS];
  const hidden = live ? live.filter((l) => l.starter && !l.want && !l.doing && !l.done_this_year).map((l) => listMeta(l.slug).label) : [];
  const counts = (l: string) => {
    const s = data?.lists.find((x) => x.slug === l);
    if (s) return s;
    const mine = local.filter((i) => i.list === l && !i.parent_id);
    return { want: mine.filter((i) => i.status === "active").length, doing: mine.filter((i) => i.status === "doing").length, done_this_year: 0 };
  };
  /** What's on a list, in its own words: the thing you're in the middle of, or the next few waiting. */
  const peek = (l: string, c: { done_this_year: number }) => {
    const on = local.filter((i) => i.list === l && !i.parent_id && !i.deleted_at);
    const now = on.find((i) => i.status === "doing");
    if (now) return `Now: ${now.title}`;
    return on.filter((i) => i.status === "active").slice(0, 3).map((i) => i.title).join(", ") || (c.done_this_year ? `${c.done_this_year} done this year` : null);
  };

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <Row gap={8} style={{ marginTop: 8 }}>
        <H1 style={{ flex: 1 }}>Lists</H1>
        <Button small kind="secondary" icon="plus" title="New list" onPress={() => setNewOpen(true)} />
        <ProfileButton />
      </Row>

      <Panel title="Free time?" line="Three things from your lists that fit" onPress={() => setFreeOpen(true)} />

      {GROUPS.map((g) => {
        const tone = TEMPLATE_TONE[g.template];
        const mine = slugs.filter((l) => (live?.find((x) => x.slug === l)?.template ?? listMeta(l).template) === g.template);
        if (!mine.length) return null;
        return (
          <Panel key={g.template} tone={tone} title={g.title} style={{ gap: 2 }}>
            {mine.map((l, n) => {
              const c = counts(l);
              return (
                <React.Fragment key={l}>
                  {n ? <Divider tone={tone} /> : null}
                  <ListRow label={listMeta(l).label} count={c.want + c.doing} line={peek(l, c)} onPress={() => router.push(`/list/${l}`)} />
                </React.Fragment>
              );
            })}
          </Panel>
        );
      })}

      <Panel tone="mind" title="Kept">
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {KEPT.map(([label, href]) => <Button key={href} small kind="secondary" title={label} onPress={() => router.push(href)} style={{ width: "48%", flexGrow: 1, minHeight: 46 }} />)}
        </View>
      </Panel>
      {hidden.length ? <Muted>Empty for now: {hidden.join(", ")}. Say “add … to {hidden[0]!.toLowerCase()}” and it shows up here.</Muted> : null}
      <FreeTime open={freeOpen} onClose={() => setFreeOpen(false)} />
      <NewList open={newOpen} onClose={() => setNewOpen(false)} onMade={() => void refresh()} />
    </Screen>
  );
}

/** One list: its name, how much is on it, and a taste of what. No icon: eleven of them side by side only shout. */
function ListRow({ label, count, line, onPress }: { label: string; count: number; line: string | null; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}, ${count} on it`}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ fontFamily: font.bodyMedium, fontSize: 16, lineHeight: 22, color: t.ink }}>{label}</Text>
        {line ? <Muted numberOfLines={1}>{line}</Muted> : null}
      </View>
      {count ? <Mono>{count}</Mono> : null}
    </Pressable>
  );
}

function NewList({ open, onClose, onMade }: { open: boolean; onClose: () => void; onMade: () => void }) {
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [template, setTemplate] = useState<ListTemplate>("notes");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function make() {
    setBusy(true); setErr(null);
    try {
      const l = await api.createList({ name: name.trim(), description: about.trim() || null, template });
      setName(""); setAbout(""); onClose(); onMade(); emit("lists");
      router.push(`/list/${l.slug}`);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }
  return (
    <Sheet visible={open} onClose={onClose} title="New list">
      <Field label="Name" value={name} onChangeText={setName} placeholder="Gifts for Maa" autoFocus />
      <Field label="What goes on it (helps Magnus file things here)" value={about} onChangeText={setAbout} placeholder="Gift ideas for her birthday and Diwali" />
      <Row style={{ flexWrap: "wrap" }} gap={8}>{TEMPLATES.map(([k, l, i]) => <Chip key={k} icon={i} label={l} selected={template === k} onPress={() => setTemplate(k)} />)}</Row>
      {err ? <Muted>{err}</Muted> : null}
      <Button title="Make it" onPress={() => void make()} disabled={!name.trim()} busy={busy} />
    </Sheet>
  );
}

/** The Free time sheet: how long, how much energy, who's around; three options that fit, from your lists. */
function FreeTime({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [mins, setMins] = useState<number | null>(60);
  const [energy, setEnergy] = useState<"low" | "medium" | "high">("medium");
  const [where, setWhere] = useState<"home" | "out" | null>(null);
  const [seed, setSeed] = useState(0);
  const picks = useMemo(() => pickFree(cachedItems(), mins, energy, where, seed), [mins, energy, where, seed, open]);
  return (
    <Sheet visible={open} onClose={onClose} title="Free time">
      <Muted>How long have you got?</Muted>
      <Row style={{ flexWrap: "wrap" }}>{[15, 30, 60, 120, null].map((m) => <Chip key={String(m)} label={m == null ? "Evening" : m < 60 ? `${m} min` : `${m / 60}h`} selected={mins === m} onPress={() => setMins(m)} />)}</Row>
      <Muted>Energy</Muted>
      <Row>{(["low", "medium", "high"] as const).map((e) => <Chip key={e} label={e[0]!.toUpperCase() + e.slice(1)} selected={energy === e} onPress={() => setEnergy(e)} />)}</Row>
      <Row>{([["home", "At home"], ["out", "Going out"]] as const).map(([k, l]) => <Chip key={k} label={l} selected={where === k} onPress={() => setWhere(where === k ? null : k)} />)}</Row>
      {picks.length ? picks.map((i) => <ItemRow key={i.id} item={i} />) : <Body>Nothing on your lists fits that yet. Add a few things to Watch or Read.</Body>}
      <Button kind="secondary" title="Three more" onPress={() => setSeed(seed + 1)} />
    </Sheet>
  );
}

function pickFree(items: Item[], mins: number | null, energy: string, where: string | null, seed: number): Item[] {
  const rank = { low: 0, medium: 1, high: 2 } as Record<string, number>;
  const ok = items.filter((i) => i.list && !i.parent_id && (i.status === "active" || i.status === "doing") && !i.someday
    && (mins == null || (i.fit?.minutes ?? 30) <= mins)
    && (!i.fit?.energy || rank[i.fit.energy]! <= rank[energy]!)
    && (!where || !i.fit?.where || i.fit.where === where));
  // Partway-through things first, then a shuffled spread across lists.
  const doing = ok.filter((i) => i.status === "doing");
  const rest = ok.filter((i) => i.status !== "doing").map((i, n) => ({ i, k: Math.sin((n + 1) * (seed + 7) * 12.9898) })).sort((a, b) => a.k - b.k).map((x) => x.i);
  const out: Item[] = [];
  const lists = new Set<string>();
  for (const i of [...doing, ...rest]) {
    if (out.length === 3) break;
    if (lists.has(i.list!) && out.length < 2 && rest.length > 3) continue;
    out.push(i); lists.add(i.list!);
  }
  return out;
}
