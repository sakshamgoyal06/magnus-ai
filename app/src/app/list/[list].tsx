import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { FlatList, Linking, Pressable, RefreshControl, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, Tile, type IconName } from "../../components/Icon";
import { itemSubtitle } from "../../components/ItemRow";
import { BackBar, Button, Card, Chip, Field, H1, H3, Muted, Row } from "../../components/ui";
import { markDone, startItem } from "../../lib/actions";
import { api, isOffline } from "../../lib/api";
import { useTopic } from "../../lib/bus";
import { cacheItems, cachedItems, getKv, setKv } from "../../lib/db";
import { askGoogle, cachedGoogle } from "../../lib/google";
import { call } from "../../lib/sync";
import { font, useTheme, type Pillar } from "../../lib/theme";
import { listMeta } from "../../lib/lists";
import type { Item, ItemPerson, JoyList, ListName, Person, YouTubeStatus } from "../../lib/types";

type View_ = "mine" | "together" | "recommend";

type Tab = "want" | "doing" | "done";

export default function ListScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { list } = useLocalSearchParams<{ list: ListName }>();
  const meta = listMeta(list);
  const media = meta.template === "media";
  const [view, setView] = useState<View_>("mine");
  const [people, setPeople] = useState<Person[]>([]);
  const [who, setWho] = useState<string | null>(null);
  const [viewItems, setViewItems] = useState<(Item & { people: ItemPerson[] })[] | null>(null);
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
  useEffect(() => {
    if (!media) return;
    api.people().then((r) => {
      const close = r.people.filter((p) => p.relation);
      setPeople(close);
      setWho((w) => w ?? close[0]?.id ?? null);
    }).catch(() => {});
  }, [media]);
  useEffect(() => {
    if (view === "mine" || !who) { setViewItems(null); return; }
    api.listView(list, view, who).then((r) => setViewItems(r.items)).catch(() => setViewItems([]));
  }, [view, who, list]);
  const whoName = people.find((p) => p.id === who)?.name ?? "them";

  const all = cachedItems(list).filter((i) => !i.parent_id && !i.deleted_at);
  const shown = all.filter((i) => tab === "want" ? (i.status === "active" || i.status === "paused") : tab === "doing" ? i.status === "doing" : i.status === "done")
    .sort((a, b) => (b.completed_at ?? b.updated_at).localeCompare(a.completed_at ?? a.updated_at));
  const data = view === "mine" ? shown : viewItems ?? [];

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
      <BackBar />
      <View style={{ paddingHorizontal: 16, gap: 10, paddingBottom: 8 }}>
        <Row gap={12}>
          <Tile name={meta.icon} pillar={meta.pillar} kind="solid" size={46} />
          <H1 style={{ flex: 1 }}>{meta.label}</H1>
        </Row>
        <Row gap={8}>
          <Button small kind="secondary" icon="dice-five" title="Surprise me" onPress={() => void surpriseMe()} />
          {list === "watch" || list === "songs" ? <Button small icon="play" kind="secondary" title="Play something" onPress={() => router.push({ pathname: "/joy", params: { list } })} /> : null}
        </Row>
        {surprise ? (
          <Card onPress={() => router.push(`/item/${surprise.id}`)}>
            <Muted>How about</Muted>
            <H3>{surprise.title}</H3>
            <Row gap={8}>
              <Button small title={meta.verb === "Watching" ? "Watch now" : "Start"} onPress={() => void startItem(surprise.id).then(() => setSurprise(null))} />
              <Button small kind="secondary" title="Another" onPress={() => void surpriseMe()} />
            </Row>
          </Card>
        ) : null}
        {list === "watch" || list === "songs" ? <YouTubeBar list={list} onChanged={() => void load()} /> : null}
        <Row gap={8}>
          <View style={{ flex: 1 }}><Field value={adding} onChangeText={setAdding} placeholder={`Add to ${meta.label}`} onSubmitEditing={() => void add()} returnKeyType="done" /></View>
          <Button title="Add" icon="plus" onPress={() => void add()} disabled={!adding.trim()} />
        </Row>
        {media && people.length ? (
          <View style={{ gap: 8 }}>
            <Row gap={8} style={{ flexWrap: "wrap" }}>
              <Chip label="Mine" selected={view === "mine"} onPress={() => setView("mine")} />
              <Chip label="Together" selected={view === "together"} onPress={() => setView("together")} />
              <Chip label="For someone" selected={view === "recommend"} onPress={() => setView("recommend")} />
            </Row>
            {view !== "mine" ? (
              <>
                {people.length > 1 ? (
                  <Row gap={8} style={{ flexWrap: "wrap" }}>
                    {people.map((p) => <Chip key={p.id} label={p.name} selected={who === p.id} onPress={() => setWho(p.id)} />)}
                  </Row>
                ) : null}
                <Muted>{view === "together" ? `Things ${whoName} hasn't seen. What ${whoName} wants comes first.` : `Things you finished that ${whoName} hasn't seen. Your favourites first.`}</Muted>
              </>
            ) : null}
          </View>
        ) : null}
        {view === "mine" ? <Row>
          {(["want", "doing", "done"] as Tab[]).map((k) => (
            <Chip key={k} label={`${k === "want" ? "Want" : k === "doing" ? meta.verb : "Done"} · ${all.filter((i) => k === "want" ? i.status === "active" || i.status === "paused" : k === "doing" ? i.status === "doing" : i.status === "done").length}`}
              selected={tab === k} onPress={() => setTab(k)} />
          ))}
        </Row> : null}
      </View>
      <FlatList
        data={data}
        keyExtractor={(i) => i.id}
        numColumns={2}
        columnWrapperStyle={{ gap: 10 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 + insets.bottom, gap: 10 }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
        ListEmptyComponent={<Muted style={{ paddingVertical: 24 }}>{view !== "mine" ? (viewItems ? `Nothing fits yet. Tell Magnus who has seen what, like “${whoName} has seen it”.` : "Loading…") : tab === "want" ? `Nothing here yet. Share from any app or say “add … to ${meta.label.toLowerCase()}”.` : tab === "doing" ? "Nothing in progress." : "Nothing finished yet."}</Muted>}
        renderItem={({ item }) => <Cover item={item} icon={meta.icon} pillar={meta.pillar} onDone={() => void markDone(item)} />}
      />
    </View>
  );
}

/** One thing on the list: its picture when it has one, otherwise its name printed on the list's own icon. */
function Cover({ item, icon, pillar, onDone }: { item: Item; icon: IconName; pillar: Pillar; onDone: () => void }) {
  const t = useTheme();
  const sub = itemSubtitle(item, new Date()).split(" · ").filter((b) => b !== listMeta(item.list ?? "").label).join(" · ") || (item.fit?.with ? `with ${item.fit.with}` : item.source_detail ?? "");
  const done = item.status === "done";
  return (
    <Pressable onPress={() => router.push(`/item/${item.id}`)} accessibilityRole="button"
      style={({ pressed }) => ({ flex: 1, maxWidth: "50%", backgroundColor: t.surface, borderRadius: 18, borderWidth: t.dark ? 0 : 1, borderColor: t.line, overflow: "hidden", opacity: pressed ? 0.8 : 1 })}>
      {item.cover_url ? <Image source={{ uri: item.cover_url }} style={{ width: "100%", aspectRatio: 1.5 }} contentFit="cover" />
        : <View pointerEvents="none" style={{ position: "absolute", right: -14, bottom: -16, opacity: 0.16 }}><Icon name={icon} size={92} color={t.pillar[pillar]} /></View>}
      <View style={{ padding: 14, gap: 4, minHeight: item.cover_url ? 0 : 116, justifyContent: "space-between" }}>
        <Text numberOfLines={3} style={{ fontFamily: font.bodySemi, fontSize: 17, lineHeight: 22, color: done ? t.muted : t.ink }}>{item.title}</Text>
        <View style={{ gap: 6 }}>
          {sub ? <Muted numberOfLines={2}>{sub}</Muted> : null}
          {item.status === "doing" ? (
            <Pressable onPress={onDone} hitSlop={8} accessibilityRole="button"><Row gap={5}><Icon name="check" size={16} /><Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: t.ink }}>Finished</Text></Row></Pressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

/** Watch and Songs live on as private "LifeOS Watch" / "LifeOS Songs" playlists on YouTube. */
function YouTubeBar({ list, onChanged }: { list: JoyList; onChanged: () => void }) {
  const [yt, setYt] = useState<YouTubeStatus | null>(() => getKv<YouTubeStatus>("youtube.status"));
  const [busy, setBusy] = useState<null | "sync" | "pull">(null);
  const [line, setLine] = useState<string | null>(null);

  useEffect(() => {
    api.youtube().then((s) => { setYt(s); setKv("youtube.status", s); }).catch(() => {});
  }, []);

  const connected = yt ? yt.connected : !!cachedGoogle()?.features.youtube;
  if (!connected) return (
    <Row gap={8}>
      <Muted style={{ flex: 1 }}>Keep this list on a private YouTube playlist</Muted>
      <Button small kind="secondary" title="Allow YouTube" onPress={() => void askGoogle("youtube").then((ok) => { if (ok) void api.youtube().then((s) => { setYt(s); setKv("youtube.status", s); }).catch(() => {}); })} />
    </Row>
  );
  const playlist = yt?.playlists[list] ?? null;
  const music = list === "songs";

  async function run(kind: "sync" | "pull") {
    setBusy(kind); setLine(null);
    try {
      if (kind === "sync") {
        const r = await api.youtubeSync(list);
        cacheItems(r.added);
        setLine(r.added.length || r.missed.length
          ? [r.added.length ? `Added ${r.added.length}` : "Added nothing new", r.missed.length ? `couldn't find ${r.missed.length}` : null].filter(Boolean).join(" · ")
          : "Already up to date");
      } else {
        const r = await api.youtubePull(list);
        cacheItems(r.imported);
        setLine(r.imported.length ? `Brought in ${r.imported.length}` : "Nothing new on YouTube");
      }
      onChanged();
      if (!playlist) void api.youtube().then((s) => { setYt(s); setKv("youtube.status", s); }).catch(() => {});
    } catch (e) {
      setLine(isOffline(e) ? "You're offline. Try again later." : e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); }
  }

  return (
    <View style={{ gap: 6 }}>
      <Row gap={8} style={{ flexWrap: "wrap" }}>
        {playlist ? <Button small kind="secondary" title={music ? "Open LifeOS Songs in YT Music" : "Open LifeOS Watch in YouTube"}
          onPress={() => void Linking.openURL(music ? playlist.musicUrl : playlist.url)} /> : null}
        <Button small kind="ghost" title="Sync to YouTube" busy={busy === "sync"} disabled={!!busy} onPress={() => void run("sync")} />
        <Button small kind="ghost" title="Bring in from YouTube" busy={busy === "pull"} disabled={!!busy} onPress={() => void run("pull")} />
      </Row>
      {line ? <Muted>{line}</Muted> : null}
    </View>
  );
}
