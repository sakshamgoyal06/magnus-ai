import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl, View } from "react-native";
import { Icon } from "../../components/Icon";
import { JournalCandidates } from "../../components/JournalCandidates";
import { EntryCard, JournalComposer, MagnusSays, MoodStrip, type ComposerHandle } from "../../components/Journal";
import { Body, Card, Empty, H1, H2, H3, Muted, PillarMark, Row, Screen } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { useTopic } from "../../lib/bus";
import { api } from "../../lib/api";
import { dayApi, type Closing } from "../../lib/day";
import { closingDay, digestLine, howItsGoing } from "../../lib/evening";
import { useCached } from "../../lib/hooks";
import { entryDay, localEntries, moodDays, refreshJournal, type LocalEntry } from "../../lib/journal";
import { ymd } from "../../lib/logic";
import { rupees } from "../../lib/spends";
import { useTheme } from "../../lib/theme";
import type { Item } from "../../lib/types";

type Day = { day: string; entries: LocalEntry[]; closing: Closing | null };

/** Entries and closed days together, newest day first. */
function byDay(entries: LocalEntry[], closings: Closing[]): Day[] {
  const days = new Map<string, Day>(closings.map((c) => [c.day, { day: c.day, entries: [], closing: c }]));
  for (const e of entries) {
    const d = entryDay(e);
    if (!days.has(d)) days.set(d, { day: d, entries: [], closing: null });
    days.get(d)!.entries.push(e);
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** Journal: talk or type at the top, how it's going, then your days, newest first. */
export default function JournalTab() {
  useTopic("journal");
  const composer = useRef<ComposerHandle>(null);
  const params = useLocalSearchParams<{ voice?: string; write?: string }>();
  const closings = useCached<{ closings: Closing[] }>("day.closings", () => dayApi.closings(), ["journal"]);
  const [refreshing, setRefreshing] = useState(false);
  const entries = localEntries(120);
  const days = byDay(entries, closings.data?.closings ?? []);

  useFocusEffect(useCallback(() => { void refreshJournal().catch(() => {}); }, []));
  // From Today or a widget: open straight into recording or typing.
  useEffect(() => {
    if (params.voice) { const id = setTimeout(() => composer.current?.startVoice(), 300); router.setParams({ voice: undefined }); return () => clearTimeout(id); }
    if (params.write) { const id = setTimeout(() => composer.current?.focusText(), 300); router.setParams({ write: undefined }); return () => clearTimeout(id); }
  }, [params.voice, params.write]);

  async function pull() {
    setRefreshing(true);
    await Promise.all([refreshJournal().catch(() => {}), closings.refresh()]);
    setRefreshing(false);
  }

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void pull()} />}>
      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <H1>Journal</H1>
        <ProfileButton />
      </Row>

      <JournalComposer ref={composer} />

      <JournalCandidates />

      {entries.length ? <HowItsGoing entries={entries} /> : null}

      {days.map((d) => <DayGroup key={d.day} d={d} />)}

      {!days.length ? (
        <Empty icon="notebook" title="Nothing here yet, and that's fine" line="Say how today went in a few words. Magnus answers, and remembers what's weighing on you and what you got past." />
      ) : null}

      <MomentsCard />
      {entries.length ? <View style={{ paddingVertical: 8 }}><Muted style={{ textAlign: "center" }}>The last 60 days are kept on this phone. Older entries stay on your server.</Muted></View> : null}
    </Screen>
  );
}

/** How often you've written lately and how it has felt. Opens the patterns. */
function HowItsGoing({ entries }: { entries: LocalEntry[] }) {
  const t = useTheme();
  const days = moodDays(entries);
  const { count, line } = howItsGoing(days, new Date());
  return (
    <Card onPress={() => router.push("/patterns")} style={{ gap: 12 }}>
      <Row>
        <View style={{ flex: 1 }}>
          <H3>{count ? `${count} of the last 14 days` : "The last 14 days"}</H3>
          <Muted>{line}</Muted>
        </View>
        <Icon name="caret-right" size={18} color={t.muted} />
      </Row>
      <MoodStrip days={days} />
    </Card>
  );
}

function dayName(day: string): string {
  const now = new Date();
  if (day === closingDay(now)) return "Today";
  const [y, m, d] = closingDay(now).split("-").map(Number) as [number, number, number];
  if (day === ymd(new Date(y, m - 1, d - 1))) return "Yesterday";
  return new Date(`${day}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" });
}

/** One day: what it held (once it's closed), Magnus's look back, and the entries. */
function DayGroup({ d }: { d: Day }) {
  const t = useTheme();
  const c = d.closing;
  const line = c ? digestLine(c.digest, rupees) : "";
  // The entry written while closing already carries the same answer.
  const told = !!c && d.entries.some((e) => e.view?.entry.reply === c.review);
  return (
    <View style={{ gap: 8, marginTop: 4 }}>
      <View>
        <Row gap={8}><H2 style={{ flex: 1 }}>{dayName(d.day)}</H2>{c ? <Icon name="moon-stars" size={18} color={t.muted} /> : null}</Row>
        {line ? <Muted>{line}</Muted> : null}
      </View>
      {c && !told ? <MagnusSays text={c.review} /> : null}
      {d.entries.map((e) => <EntryCard key={e.clientId} e={e} inDay />)}
    </View>
  );
}

/** Moments Magnus kept from Chat: the latest few, and the way into all of them. */
function MomentsCard() {
  const t = useTheme();
  const { data } = useCached<{ items: Item[] }>("moments", () => api.items({ type: "moment" }), ["items"]);
  const moments = (data?.items ?? []).filter((i) => !i.deleted_at).sort((a, b) => b.created_at.localeCompare(a.created_at));
  return (
    <Card onPress={() => router.push("/moments")}>
      <Row style={{ justifyContent: "space-between" }}>
        <Row gap={6}><Icon name="flower" size={16} color={t.ink} /><H2>Moments</H2></Row>
        <Muted>{moments.length ? `${moments.length} · See all` : "See all"}</Muted>
      </Row>
      {moments.slice(0, 3).map((m) => <Row key={m.id} gap={10} style={{ paddingVertical: 2 }}><PillarMark pillar={m.pillar} size={18} /><Body style={{ flex: 1 }} numberOfLines={1}>{m.title}</Body></Row>)}
      {!moments.length ? <Muted>Things you ask Magnus to note in Chat (“note this: …”) show up here.</Muted> : null}
    </Card>
  );
}
