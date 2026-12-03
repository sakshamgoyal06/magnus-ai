import { router } from "expo-router";
import React, { useMemo, useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { ItemRow } from "../../components/ItemRow";
import { Body, Button, Chip, H1, H3, Muted, Row, Screen, Sheet } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { api } from "../../lib/api";
import { useTopic } from "../../lib/bus";
import { cachedItems } from "../../lib/db";
import { useCached } from "../../lib/hooks";
import { font, useTheme } from "../../lib/theme";
import { LIST_META, LISTS, type Item, type ListName } from "../../lib/types";

type Summary = Awaited<ReturnType<typeof api.listsSummary>>;
const ICON: Record<ListName, string> = { watch: "🎬", songs: "🎵", read: "📚", ideas: "💡", poetry: "🪶", stories: "📖", travel: "🧭", food: "🍜", wishlist: "🎁" };

export default function Lists() {
  const t = useTheme();
  const { data, loading, refresh } = useCached<Summary>("lists.summary", () => api.listsSummary(), ["items"]);
  useTopic("items");
  const [freeOpen, setFreeOpen] = useState(false);
  const local = cachedItems();
  const counts = (l: ListName) => {
    const s = data?.lists.find((x) => x.list === l);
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
      <Row gap={8}><Button small kind="secondary" title="For the tank" onPress={() => router.push("/joy")} /><Button small title="Free time?" onPress={() => setFreeOpen(true)} /></Row>
      <Muted>Everything you want to watch, read, hear, try and make. Say “add … to watch” or share it from any app.</Muted>

      {doingNow.length ? (
        <View style={{ gap: 4 }}>
          <H3>In progress</H3>
          {doingNow.map((i) => <ItemRow key={i.id} item={i} />)}
        </View>
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {LISTS.map((l) => {
          const c = counts(l);
          const color = t.pillar[LIST_META[l].pillar];
          return (
            <Pressable key={l} onPress={() => router.push(`/list/${l}`)} accessibilityRole="button" accessibilityLabel={`${LIST_META[l].label} list`}
              style={({ pressed }) => ({ width: "48%", flexGrow: 1, backgroundColor: t.surface, borderRadius: 16, borderWidth: 1, borderColor: t.line, padding: 14, gap: 6, opacity: pressed ? 0.8 : 1 })}>
              <Row style={{ justifyContent: "space-between" }}>
                <Text style={{ fontSize: 22 }}>{ICON[l]}</Text>
                {c.doing ? <Text style={{ fontFamily: font.bodySemi, fontSize: 12, color }}>{c.doing} on</Text> : null}
              </Row>
              <H3>{LIST_META[l].label}</H3>
              <Muted>{c.want} waiting{c.done_this_year ? ` · ${c.done_this_year} done in ${data?.year ?? "this year"}` : ""}</Muted>
            </Pressable>
          );
        })}
      </View>
      <FreeTime open={freeOpen} onClose={() => setFreeOpen(false)} />
    </Screen>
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
