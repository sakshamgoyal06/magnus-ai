import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl, View } from "react-native";
import { Icon } from "../../components/Icon";
import { JournalCandidates } from "../../components/JournalCandidates";
import { EntryCard, JournalComposer, MagnusSays, MoodStrip, type ComposerHandle } from "../../components/Journal";
import { Button, Card, Empty, H1, H2, H3, Muted, NavRow, Row, Screen } from "../../components/ui";
import { MomentSheet, MomentsOfDay } from "../../components/MomentSheet";
import { ProfileButton } from "../../components/ProfileButton";
import { useTopic } from "../../lib/bus";
import { dayApi, type Closing } from "../../lib/day";
import { closingDay, digestLine, howItsGoing } from "../../lib/evening";
import { useCached } from "../../lib/hooks";
import { entryDay, localEntries, moodDays, refreshJournal, type LocalEntry } from "../../lib/journal";
import { ymd } from "../../lib/logic";
import { localMoments, momentDay, refreshMomentPhotos } from "../../lib/moments";
import { rupees } from "../../lib/spends";
import { useTheme } from "../../lib/theme";
import type { Item } from "../../lib/types";

type Day = { day: string; entries: LocalEntry[]; moments: Item[]; closing: Closing | null };

/** Entries, moments and closed days together, newest day first. */
function byDay(entries: LocalEntry[], moments: Item[], closings: Closing[]): Day[] {
  const days = new Map<string, Day>(closings.map((c) => [c.day, { day: c.day, entries: [], moments: [], closing: c }]));
  const on = (day: string) => {
    if (!days.has(day)) days.set(day, { day, entries: [], moments: [], closing: null });
    return days.get(day)!;
  };
  for (const e of entries) on(entryDay(e)).entries.push(e);
  for (const m of moments) on(momentDay(m)).moments.push(m);
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

/** Journal: talk or type at the top, add a moment or close the day, how it's going, then your days, newest first. */
export default function JournalTab() {
  useTopic("journal", "items");
  const composer = useRef<ComposerHandle>(null);
  const params = useLocalSearchParams<{ voice?: string; write?: string }>();
  const closings = useCached<{ closings: Closing[] }>("day.closings", () => dayApi.closings(), ["journal"]);
  const [refreshing, setRefreshing] = useState(false);
  const entries = localEntries(120);
  // The same 60 days as entries; older ones are under All moments.
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const moments = localMoments();
  const days = byDay(entries, moments.filter((m) => m.created_at >= since), closings.data?.closings ?? []);
  const [adding, setAdding] = useState(false);

  useFocusEffect(useCallback(() => { void refreshJournal().catch(() => {}); void refreshMomentPhotos().catch(() => {}); }, []));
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

      <Row gap={8}>
        <Button kind="secondary" icon="flower" title="Add a moment" onPress={() => setAdding(true)} style={{ flex: 1, paddingHorizontal: 8 }} />
        <Button kind="secondary" icon="moon-stars" title="Close the day" onPress={() => router.push("/close-day")} style={{ flex: 1, paddingHorizontal: 8 }} />
      </Row>
      <MomentSheet visible={adding} onClose={() => setAdding(false)} />

      <JournalCandidates />

      {entries.length ? <HowItsGoing entries={entries} /> : null}

      {days.map((d) => <DayGroup key={d.day} d={d} />)}

      {!days.length ? (
        <Empty icon="notebook" title="Nothing here yet, and that's fine" line="Say how today went in a few words. Magnus answers, and remembers what's weighing on you and what you got past." />
      ) : null}

      {moments.length ? <Card style={{ paddingVertical: 6 }}><NavRow icon="flower" label="All moments" line={`${moments.length} kept`} onPress={() => router.push("/moments")} /></Card> : null}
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

/** One day: what it held (once it's closed), Magnus's look back, the entries and the moments. */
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
      {d.moments.length ? <MomentsOfDay items={d.moments} /> : null}
    </View>
  );
}
