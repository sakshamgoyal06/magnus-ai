import Feather from "@expo/vector-icons/Feather";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { itemSubtitle } from "../../components/ItemRow";
import { Body, Button, Card, Chip, Field, H1, H3, Muted, PillarDot, Row } from "../../components/ui";
import { markDone, startItem } from "../../lib/actions";
import { api } from "../../lib/api";
import { useTopic } from "../../lib/bus";
import { cacheItems, cachedItems } from "../../lib/db";
import { call } from "../../lib/sync";
import { font, useTheme } from "../../lib/theme";
import { LIST_META, type Item, type ListName } from "../../lib/types";

type Tab = "want" | "doing" | "done";

export default function ListScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { list } = useLocalSearchParams<{ list: ListName }>();
  const meta = LIST_META[list] ?? { label: list, pillar: "joy", verb: "Doing" };
  useTopic("items");
  const [tab, setTab] = useState<Tab>("want");
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState("");
  const [surprise, setSurprise] = useState<Item | null>(null);
  const [skip, setSkip] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try { cacheItems((await api.items({ list })).items); } catch { /* offline */ } finally { setLoading(false); }
  }, [list]);
  useEffect(() => { void load(); }, [load]);

  const all = cachedItems(list).filter((i) => !i.parent_id && !i.deleted_at);
  const shown = all.filter((i) => tab === "want" ? (i.status === "active" || i.status === "paused") : tab === "doing" ? i.status === "doing" : i.status === "done")
    .sort((a, b) => (b.completed_at ?? b.updated_at).localeCompare(a.completed_at ?? a.updated_at));
  const color = t.pillar[meta.pillar];

  async function add() {
    const title = adding.trim();
    if (!title) return;
    setAdding("");
    await call({ method: "POST", path: "/v1/items", json: { type: list === "ideas" ? "idea" : "list_item", list, title, pillar: meta.pillar } });
    void load();
  }

  async function surpriseMe() {
    try {
      const r = await api.surprise(list, undefined, skip);
      setSurprise(r.pick);
      if (r.pick) setSkip((s) => [...s, r.pick!.id]);
    } catch {
      const pool = all.filter((i) => i.status === "active" && !skip.includes(i.id));
      setSurprise(pool[Math.floor(Math.random() * pool.length)] ?? null);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top }}>
      <View style={{ paddingHorizontal: 16, gap: 10, paddingBottom: 8 }}>
        <Row style={{ paddingVertical: 8 }}>
          <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
        </Row>
        <Row style={{ justifyContent: "space-between" }}>
          <Row><PillarDot pillar={meta.pillar} size={10} /><H1>{meta.label}</H1></Row>
          <Button small title="Surprise me" onPress={() => void surpriseMe()} />
        </Row>
        {surprise ? (
          <Card edge={color} onPress={() => router.push(`/item/${surprise.id}`)}>
            <Muted>How about</Muted>
            <H3>{surprise.title}</H3>
            <Row gap={8}>
              <Button small title={meta.verb === "Watching" ? "Watch now" : "Start"} onPress={() => void startItem(surprise.id).then(() => setSurprise(null))} />
              <Button small kind="secondary" title="Another" onPress={() => void surpriseMe()} />
            </Row>
          </Card>
        ) : null}
        <Row gap={8}>
          <View style={{ flex: 1 }}><Field value={adding} onChangeText={setAdding} placeholder={`Add to ${meta.label}`} onSubmitEditing={() => void add()} returnKeyType="done" /></View>
          <Button title="Add" onPress={() => void add()} disabled={!adding.trim()} />
        </Row>
        <Row>
          {(["want", "doing", "done"] as Tab[]).map((k) => (
            <Chip key={k} label={`${k === "want" ? "Want" : k === "doing" ? meta.verb : "Done"} · ${all.filter((i) => k === "want" ? i.status === "active" || i.status === "paused" : k === "doing" ? i.status === "doing" : i.status === "done").length}`}
              selected={tab === k} onPress={() => setTab(k)} />
          ))}
        </Row>
      </View>
      <FlatList
        data={shown}
        keyExtractor={(i) => i.id}
        numColumns={2}
        columnWrapperStyle={{ gap: 10 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 + insets.bottom, gap: 10 }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
        ListEmptyComponent={<Muted style={{ paddingVertical: 24 }}>{tab === "want" ? `Nothing here yet. Share from any app or say “add … to ${meta.label.toLowerCase()}”.` : tab === "doing" ? "Nothing in progress." : "Nothing finished yet."}</Muted>}
        renderItem={({ item }) => <Tile item={item} color={color} onDone={() => void markDone(item)} />}
      />
    </View>
  );
}

function Tile({ item, color, onDone }: { item: Item; color: string; onDone: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => router.push(`/item/${item.id}`)} style={({ pressed }) => ({ flex: 1, maxWidth: "50%", backgroundColor: t.surface, borderRadius: 16, borderWidth: 1, borderColor: t.line, overflow: "hidden", opacity: pressed ? 0.85 : 1 })}>
      {item.cover_url ? (
        <Image source={{ uri: item.cover_url }} style={{ width: "100%", aspectRatio: 1.5 }} contentFit="cover" />
      ) : (
        <View style={{ width: "100%", aspectRatio: 2.4, backgroundColor: color + "22", justifyContent: "flex-end", padding: 10 }}>
          <Text numberOfLines={2} style={{ fontFamily: font.heading, fontSize: 16, color }}>{item.title}</Text>
        </View>
      )}
      <View style={{ padding: 10, gap: 4 }}>
        {item.cover_url ? <Body numberOfLines={2} style={{ fontFamily: font.bodySemi }}>{item.title}</Body> : null}
        <Muted numberOfLines={2}>{itemSubtitle(item) || (item.fit?.with ? `with ${item.fit.with}` : item.source_detail ?? " ")}</Muted>
        {item.status === "doing" ? (
          <Pressable onPress={onDone} hitSlop={6}><Text style={{ fontFamily: font.bodySemi, color: t.ink }}>Finished</Text></Pressable>
        ) : null}
      </View>
    </Pressable>
  );
}
