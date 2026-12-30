import * as Haptics from "expo-haptics";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { Icon, Tile } from "../../components/Icon";
import { JournalCandidates } from "../../components/JournalCandidates";
import { CompleteJournal, useJournalDraft, type JournalHandle } from "../../components/CompleteJournal";
import { EntryInDay, MagnusSays, MoodStrip } from "../../components/Journal";
import { YourWeek } from "../../components/BookPage";
import { Body, Button, Divider, Empty, Few, H1, Muted, NavRow, Panel, Row, Screen } from "../../components/ui";
import { MomentsOfDay } from "../../components/MomentsOfDay";
import { OffYourMind } from "../../components/OffYourMind";
import { ProfileButton } from "../../components/ProfileButton";
import { useTopic } from "../../lib/bus";
import { dayApi, saveJournal, type CloseDraft, type Closing } from "../../lib/day";
import { closingDay, digestLine, howItsGoing } from "../../lib/evening";
import { useCached } from "../../lib/hooks";
import { entryDay, localEntries, moodDays, moodIcon, moodLabel, refreshJournal, type LocalEntry } from "../../lib/journal";
import { ymd } from "../../lib/logic";
import { localMoments, momentDay, photosOnly, refreshMomentPhotos } from "../../lib/moments";
import { rupees } from "../../lib/spends";
import { weekTitle, type Shelf } from "../../lib/weekBook";
import { bookApi } from "../../lib/weekBookApi";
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

/** Journal: today, the last week and seven days of mood. Everything before today is in one section, closed until it's tapped. */
export default function JournalTab() {
  const t = useTheme();
  useTopic("journal", "items");
  const composer = useRef<JournalHandle>(null);
  const params = useLocalSearchParams<{ voice?: string; write?: string }>();
  const closings = useCached<{ closings: Closing[] }>("day.closings", () => dayApi.closings(), ["journal"]);
  const shelf = useCached<Shelf>("journal.shelf", () => bookApi.shelf(), ["journal"]);
  const [refreshing, setRefreshing] = useState(false);
  const entries = localEntries(120);
  // The same 60 days as entries; older ones are under All moments.
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
  const moments = localMoments();
  const days = byDay(entries, moments.filter((m) => m.created_at >= since), closings.data?.closings ?? []);
  const { draft, change, reload } = useJournalDraft(() => closingDay(new Date()));
  /** The last thing emptied out here, to show where it went. */
  const [dumpId, setDumpId] = useState<string | null>(null);

  async function save(d: CloseDraft) {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const id = await saveJournal(d);
    if (id) setDumpId(id);
    reload();
  }

  // Close the day writes into the same draft, and a new day starts a new one.
  useFocusEffect(useCallback(() => { reload(); }, []));

  useFocusEffect(useCallback(() => { void refreshJournal().catch(() => {}); void refreshMomentPhotos().catch(() => {}); }, []));
  // From Today or a widget: open straight into recording or typing.
  useEffect(() => {
    if (params.voice) { const id = setTimeout(() => composer.current?.startVoice(), 300); router.setParams({ voice: undefined }); return () => clearTimeout(id); }
    if (params.write) { const id = setTimeout(() => composer.current?.focusText(), 300); router.setParams({ write: undefined }); return () => clearTimeout(id); }
  }, [params.voice, params.write]);

  async function pull() {
    setRefreshing(true);
    await Promise.all([refreshJournal().catch(() => {}), closings.refresh(), shelf.refresh()]);
    setRefreshing(false);
  }

  const today = closingDay(new Date());
  const week = shelf.data?.latest ?? null;
  const now = days.find((d) => d.day === today), before = days.filter((d) => d.day !== today);

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void pull()} />}>
      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <H1>Journal</H1>
        <ProfileButton />
      </Row>

      <CompleteJournal ref={composer} draft={draft} change={change} foot={({ empty, settle }) => (
        <Row gap={8} style={{ marginTop: 4 }}>
          <Button small kind="secondary" icon="moon-stars" title="Close the day" onPress={() => void settle().then(() => router.push("/close-day"))} style={{ flex: 1, minHeight: 48, paddingHorizontal: 8 }} />
          <Button small title="Save" disabled={empty} onPress={() => void settle().then(save)} style={{ flex: 1, minHeight: 48, paddingHorizontal: 8 }} />
        </Row>
      )} />
      {dumpId ? <OffYourMind clientId={dumpId} /> : null}

      <JournalCandidates />

      {now ? <Panel title="Today" line={dayLine(now)} right={now.closing ? <Icon name="moon-stars" size={18} color={t.muted} /> : null}><DayBody d={now} /></Panel> : null}
      {week ? <YourWeek s={week} title={weekTitle(week, today)} /> : null}
      {entries.length ? <LastDays entries={entries} /> : null}

      {!days.length ? (
        <Empty icon="notebook" title="Nothing here yet, and that's fine" line="Say how today went in a few words. Magnus answers, and remembers what's weighing on you and what you got past." />
      ) : null}

      {before.length || moments.length || shelf.data?.weeks.length ? (
        <Earlier days={before} moments={moments.length} weeks={!!shelf.data?.weeks.length} trip={shelf.data?.trips[0]?.title} />
      ) : null}
    </Screen>
  );
}

/** The last seven days' mood, and how they compare. Opens the patterns. */
function LastDays({ entries }: { entries: LocalEntry[] }) {
  const days = moodDays(entries);
  return (
    <Panel icon="chart-bar" title="Last 7 days" line={howItsGoing(days, new Date()).line} onPress={() => router.push("/patterns")}>
      <MoodStrip days={days} last={7} />
    </Panel>
  );
}

function dayName(day: string): string {
  const now = new Date();
  const [y, m, d] = closingDay(now).split("-").map(Number) as [number, number, number];
  if (day === ymd(new Date(y, m - 1, d - 1))) return "Yesterday";
  return new Date(`${day}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" });
}

/** What a closed day held: things done, steps, money. */
const dayLine = (d: Day) => (d.closing ? digestLine(d.closing.digest, rupees) || null : null);

/** One day: Magnus's look back, the entries, then the moments. */
function DayBody({ d }: { d: Day }) {
  const c = d.closing;
  // Photos added to the day's words sit right under them.
  const withDay = d.moments.filter(photosOnly), moments = d.moments.filter((m) => !photosOnly(m));
  // The entry written while closing already carries the same answer.
  const told = !!c && d.entries.some((e) => e.view?.entry.reply === c.review);
  return (
    <>
      {c && !told ? <MagnusSays text={c.review} /> : null}
      {d.entries.map((e, i) => <React.Fragment key={e.clientId}>{i ? <Divider /> : null}<EntryInDay e={e} /></React.Fragment>)}
      {withDay.length ? <MomentsOfDay items={withDay} /> : null}
      {moments.length ? <>{d.entries.length || withDay.length ? <Divider /> : null}<MomentsOfDay items={moments} /></> : null}
    </>
  );
}

/** Every day before today, closed until it's tapped: then a line each, how it felt and what it was about. Tap a day to open it here. */
function Earlier({ days, moments, weeks, trip }: { days: Day[]; moments: number; weeks: boolean; trip?: string }) {
  const t = useTheme();
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Panel icon="notebook" title="Previous days" line={shown || !days[0] ? null : `${dayName(days[0].day)} and before`} onPress={() => setShown(!shown)} open={shown}>
      {shown ? <>
      <Few items={days} max={7}>{(d) => {
        const e = d.entries[0];
        const mood = d.closing?.mood ?? e?.view?.entry.mood ?? e?.mood ?? null;
        const about = e?.view?.entry.summary ?? e?.words ?? d.moments[0]?.title ?? (mood != null ? moodLabel(mood) : dayLine(d));
        const on = open === d.day;
        return (
          <View key={d.day}>
            <Pressable onPress={() => setOpen(on ? null : d.day)} accessibilityRole="button" accessibilityState={{ expanded: on }}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingVertical: 6, opacity: pressed ? 0.6 : 1 })}>
              <Tile name={mood != null ? moodIcon(mood) : d.moments.length ? "flower" : "notebook"} tone="mind" size={36} />
              <View style={{ flex: 1 }}>
                <Muted>{dayName(d.day)}</Muted>
                <Body numberOfLines={1}>{about}</Body>
              </View>
              <Icon name={on ? "caret-up" : "caret-down"} size={14} color={t.muted} />
            </Pressable>
            {on ? <View style={{ gap: 10, paddingBottom: 12 }}>{dayLine(d) ? <Muted>{dayLine(d)}</Muted> : null}<DayBody d={d} /><Divider /></View> : null}
          </View>
        );
      }}</Few>
      {days.length ? <Divider /> : null}
      {weeks ? <NavRow icon="calendar-dots" label="Weeks and trips" line={trip} onPress={() => router.push("/weeks")} /> : null}
      {moments ? <NavRow icon="flower" label="All moments" line={`${moments} kept`} onPress={() => router.push("/moments")} /> : null}
      <Muted>The last 60 days are kept on this phone. Older entries stay on your server.</Muted>
      </> : null}
    </Panel>
  );
}
