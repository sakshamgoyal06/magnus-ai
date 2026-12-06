import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl } from "react-native";
import { LinkText, SpendRow } from "../components/SpendBits";
import { Body, Button, Card, Chip, Field, H1, Label, Muted, Row, Screen } from "../components/ui";
import { cachedGoogle, googleStatus } from "../lib/google";
import { checkGmail, followSync, runningSync, syncLabel } from "../lib/spendUndo";
import { useCached } from "../lib/hooks";
import { ago, shortDate, spendsApi, type ActivityFilter, type ActivityRow, type GmailMode, type SyncJob } from "../lib/spends";
import { useTheme } from "../lib/theme";

const FILTERS: { key: ActivityFilter; label: string }[] = [
  { key: "all", label: "All" }, { key: "review", label: "Needs a look" }, { key: "gmail", label: "From Gmail" }, { key: "chat", label: "From chat" },
];

/** Activity: every spend, from chat, the + button and Gmail, newest first. Tap one to read, fix or explain it. */
export default function Activity() {
  const t = useTheme();
  const params = useLocalSearchParams<{ filter?: string }>();
  const [filter, setFilter] = useState<ActivityFilter>((FILTERS.find((f) => f.key === params.filter)?.key) ?? "all");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const { data, loading, refresh, error } = useCached<{ spends: ActivityRow[]; lastSync: string | null; gmailMode: GmailMode }>(
    `money.activity.${filter}.${query}`, () => spendsApi.activity(filter, { q: query || undefined }), ["spends"],
  );
  const [more, setMore] = useState<ActivityRow[]>([]);
  const [end, setEnd] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [gmailOn, setGmailOn] = useState(cachedGoogle()?.features.gmail ?? false);
  useEffect(() => { googleStatus().then((g) => setGmailOn(g.features.gmail)).catch(() => undefined); }, []);
  useEffect(() => { setMore([]); setEnd(false); }, [filter, query, data]);
  useEffect(() => { const id = setTimeout(() => setQuery(q.trim()), 350); return () => clearTimeout(id); }, [q]);

  const rows = [...(data?.spends ?? []), ...more];

  async function loadMore() {
    const last = rows[rows.length - 1];
    if (!last) return;
    const r = await spendsApi.activity(filter, { before: last.spent_at, q: query || undefined });
    if (!r.spends.length) setEnd(true);
    setMore((m) => [...m, ...r.spends]);
  }

  const [progress, setProgress] = useState<string | null>(null);
  // A check started earlier keeps running on the server: pick it up when you come back.
  useEffect(() => { void runningSync().then((j) => { if (j) void sync(j); }); }, []);

  async function sync(resume?: SyncJob) {
    setSyncing(true);
    try {
      const r = resume ? await followSync((j) => setProgress(syncLabel(j)), resume) : await checkGmail((j) => setProgress(syncLabel(j)));
      if (!r) return;
      setGmailOn(true);
      setNote(r.added || r.merged ? `Found ${r.added} new${r.merged ? `, matched ${r.merged} you'd told me` : ""}.` : "Up to date. No new bank emails.");
    } catch (e) {
      Alert.alert("Couldn't check Gmail", e instanceof Error ? e.message : String(e));
    } finally { setSyncing(false); setProgress(null); }
  }

  async function answer(r: ActivityRow, kind: "same" | "different" | "fine") {
    try {
      if (kind === "same" && r.duplicate_of) await spendsApi.merge(r.id, r.duplicate_of);
      else if (kind === "different") await spendsApi.separate(r.id);
      else await spendsApi.edit(r.id, { reviewed: true });
    } catch (e) { Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)); }
  }

  let lastDay = "";
  return (
    <Screen
      header={
        <Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
          <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Back"><Feather name="arrow-left" size={24} color={t.ink} /></Pressable>
          {gmailOn || cachedGoogle()?.configured ? <Button small kind="secondary" title={gmailOn ? "Check Gmail now" : "Allow Gmail"} busy={syncing} onPress={() => void sync()} /> : null}
        </Row>
      }
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>Activity</H1>
      <Muted>
        Every spend, from chat and Gmail. {data?.lastSync ? `Gmail checked ${ago(data.lastSync)}.` : ""}
        {data?.gmailMode === "tap" ? " Gmail is read only when you tap." : ""}
      </Muted>
      {note ? <Card><Row style={{ justifyContent: "space-between" }}><Body style={{ flex: 1 }}>{note}</Body><LinkText label="OK" onPress={() => setNote(null)} /></Row></Card> : null}
      {progress ? <Muted>{progress} It keeps going if you leave the app.</Muted> : null}
      <Row style={{ flexWrap: "wrap" }}>
        {FILTERS.map((f) => <Chip key={f.key} label={f.label} selected={filter === f.key} onPress={() => setFilter(f.key)} />)}
      </Row>
      <Field value={q} onChangeText={setQ} placeholder="Search place, why or note" returnKeyType="search" />
      {error ? <Muted>{error}</Muted> : null}
      {rows.length ? rows.map((r) => {
        const day = shortDate(r.spent_at);
        const header = day !== lastDay ? <Label key={`d${r.id}`} style={{ marginTop: 8 }}>{day}</Label> : null;
        lastDay = day;
        return (
          <React.Fragment key={r.id}>
            {header}
            <SpendRow s={r} sources={r.sources} onPress={() => router.push(`/spend/${r.id}`)} right={r.needs_look ? (
              r.status === "possible_duplicate" ? (
                <Row gap={16} style={{ marginTop: 4 }}>
                  <Muted style={{ color: t.pillar.wealth }}>Same as an earlier one?</Muted>
                  <LinkText label="Same" onPress={() => void answer(r, "same")} />
                  <LinkText label="Different" onPress={() => void answer(r, "different")} />
                </Row>
              ) : (
                <Row gap={16} style={{ marginTop: 4 }}>
                  <Muted style={{ color: t.pillar.wealth }}>What was this?</Muted>
                  <LinkText label="Add why" onPress={() => router.push(`/spend/${r.id}`)} />
                  <LinkText label="It's fine" onPress={() => void answer(r, "fine")} />
                </Row>
              )
            ) : null} />
          </React.Fragment>
        );
      }) : (
        <Muted>{!data ? "Loading…" : filter === "review" ? "Nothing needs a look. All clear." : "No spends here yet."}</Muted>
      )}
      {rows.length >= 60 && !end ? <Button kind="ghost" title="Show older" onPress={() => void loadMore()} /> : null}
    </Screen>
  );
}
