import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { ItemRow } from "../../components/ItemRow";
import { Body, Button, Chip, Field, H1, H3, Muted, Row, Screen, Sheet } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { api } from "../../lib/api";
import { useTopic } from "../../lib/bus";
import { cachedItems } from "../../lib/db";
import { useCached } from "../../lib/hooks";
import { font, useTheme } from "../../lib/theme";
import { listMeta, rememberLists } from "../../lib/lists";
import { emit } from "../../lib/bus";
import { LISTS, type Item, type ListTemplate } from "../../lib/types";

type Summary = Awaited<ReturnType<typeof api.lists>>;
/** Things you keep that aren't lists: who's who, moments from chat, journal entries, and notes. */
const KEPT: [React.ComponentProps<typeof Feather>["name"], string, "/mind" | "/people" | "/moments" | "/journal" | "/kind/notes"][] = [
  ["layers", "On my mind", "/mind"], ["users", "People", "/people"], ["star", "Moments", "/moments"], ["feather", "Journal", "/journal"], ["file-text", "Notes", "/kind/notes"],
];
const TEMPLATES: [ListTemplate, string][] = [["media", "Things to watch, read or hear"], ["place", "Places to go"], ["shopping", "Things to buy"], ["checklist", "Steps to tick off"], ["notes", "Anything else"]];

export default function Lists() {
  const t = useTheme();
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
  const doingNow = local.filter((i) => i.list && i.status === "doing" && !i.parent_id).slice(0, 5);

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <H1>Lists</H1>
        <ProfileButton />
      </Row>
      <Pressable onPress={() => setFreeOpen(true)} accessibilityRole="button" accessibilityLabel="Free time? Pick something from your lists"
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: t.action, borderRadius: 14, minHeight: 52, paddingHorizontal: 16, opacity: pressed ? 0.8 : 1 })}>
        <Feather name="coffee" size={20} color={t.actionInk} />
        <Text style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 15, color: t.actionInk }}>Free time? Three things that fit</Text>
        <Feather name="chevron-right" size={18} color={t.actionInk} />
      </Pressable>

      {doingNow.length ? (
        <View style={{ gap: 4 }}>
          <H3>In progress</H3>
          {doingNow.map((i) => <ItemRow key={i.id} item={i} />)}
        </View>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {slugs.map((l) => {
          const c = counts(l);
          const meta = listMeta(l);
          const color = t.pillar[meta.pillar];
          return (
            <Pressable key={l} onPress={() => router.push(`/list/${l}`)} accessibilityRole="button" accessibilityLabel={`${meta.label} list`}
              style={({ pressed }) => ({ width: "48%", flexGrow: 1, backgroundColor: t.surface, borderRadius: 16, borderWidth: 1, borderColor: t.line, padding: 14, gap: 6, opacity: pressed ? 0.8 : 1 })}>
              <Row style={{ justifyContent: "space-between" }}>
                <Text style={{ fontSize: 22 }}>{meta.icon}</Text>
                {c.doing ? <Text style={{ fontFamily: font.bodySemi, fontSize: 12, color }}>{c.doing} on</Text> : null}
              </Row>
              <H3>{meta.label}</H3>
              <Muted>{c.want} waiting{c.done_this_year ? ` · ${c.done_this_year} done in ${data?.year ?? "this year"}` : ""}</Muted>
            </Pressable>
          );
        })}
        <Pressable onPress={() => setNewOpen(true)} accessibilityRole="button" accessibilityLabel="New list"
          style={({ pressed }) => ({ width: "48%", flexGrow: 1, borderRadius: 16, borderWidth: 1, borderStyle: "dashed", borderColor: t.line, padding: 14, gap: 6, justifyContent: "center", opacity: pressed ? 0.8 : 1 })}>
          <H3>+ New list</H3>
          <Muted>{hidden.length ? `Or just say “add … to ${hidden[0]!.toLowerCase()}”. Waiting empty: ${hidden.join(", ")}` : "Gifts for Maa, Goa trip, books for later…"}</Muted>
        </Pressable>
      </View>
      <H3>Kept</H3>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {KEPT.map(([icon, label, href]) => (
          <Pressable key={href} onPress={() => router.push(href)} accessibilityRole="button" accessibilityLabel={label}
            style={({ pressed }) => ({ width: "48%", flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: t.surface, borderRadius: 16, borderWidth: 1, borderColor: t.line, padding: 14, opacity: pressed ? 0.8 : 1 })}>
            <Feather name={icon} size={18} color={t.ink} />
            <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.ink }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <Muted>Everything you want to watch, read, hear, try and make. Say “add … to watch” or share it from any app. Name a new list and Magnus makes it.</Muted>
      <FreeTime open={freeOpen} onClose={() => setFreeOpen(false)} />
      <NewList open={newOpen} onClose={() => setNewOpen(false)} onMade={() => void refresh()} />
    </Screen>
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
      <Row style={{ flexWrap: "wrap" }} gap={8}>{TEMPLATES.map(([k, l]) => <Chip key={k} label={l} selected={template === k} onPress={() => setTemplate(k)} />)}</Row>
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
