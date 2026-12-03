import Feather from "@expo/vector-icons/Feather";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { EntryCard, JournalComposer, MoodStrip, type ComposerHandle } from "../../components/Journal";
import { Empty, H1, H2, Muted, Row, Screen } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { useTopic } from "../../lib/bus";
import { useCached } from "../../lib/hooks";
import { journalApi, localEntries, refreshJournal, type Patterns } from "../../lib/journal";
import { useTheme } from "../../lib/theme";

/** Journal: talk or type at the top, the last two weeks of mood, then entries newest first. */
export default function JournalTab() {
  const t = useTheme();
  useTopic("journal");
  const composer = useRef<ComposerHandle>(null);
  const params = useLocalSearchParams<{ voice?: string; write?: string }>();
  const patterns = useCached<Patterns>("journal.patterns", () => journalApi.patterns(), ["journal"]);
  const [refreshing, setRefreshing] = useState(false);
  const entries = localEntries(120);

  useEffect(() => { void refreshJournal().catch(() => {}); }, []);
  // From the shutdown screen or a widget: open straight into recording or typing.
  useEffect(() => {
    if (params.voice) { const id = setTimeout(() => composer.current?.startVoice(), 300); router.setParams({ voice: undefined }); return () => clearTimeout(id); }
    if (params.write) { const id = setTimeout(() => composer.current?.focusText(), 300); router.setParams({ write: undefined }); return () => clearTimeout(id); }
  }, [params.voice, params.write]);

  async function pull() {
    setRefreshing(true);
    await Promise.all([refreshJournal().catch(() => {}), patterns.refresh()]);
    setRefreshing(false);
  }

  const today = new Date().toDateString();
  const todays = entries.filter((e) => new Date(e.createdAt).toDateString() === today);
  const earlier = entries.filter((e) => new Date(e.createdAt).toDateString() !== today);

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void pull()} />}>
      <Row style={{ justifyContent: "space-between", paddingTop: 8 }}>
        <H1>Journal</H1>
        <Row gap={18}>
          <Pressable onPress={() => router.push("/threads")} hitSlop={10} accessibilityLabel="Threads"><Feather name="git-commit" size={22} color={t.ink} /></Pressable>
          <Pressable onPress={() => router.push("/patterns")} hitSlop={10} accessibilityLabel="Patterns"><Feather name="bar-chart-2" size={22} color={t.ink} /></Pressable>
          <ProfileButton />
        </Row>
      </Row>

      <JournalComposer ref={composer} />

      {patterns.data?.days.length ? (
        <Pressable onPress={() => router.push("/patterns")}><MoodStrip days={patterns.data.days} /></Pressable>
      ) : null}

      {todays.length ? <H2>Today</H2> : null}
      {todays.map((e) => <EntryCard key={e.clientId} e={e} />)}

      {earlier.length ? <H2>Earlier</H2> : null}
      {earlier.map((e) => <EntryCard key={e.clientId} e={e} />)}

      {!entries.length ? (
        <Empty title="Nothing here yet, and that's fine" line="Say how today went in a few words. Magnus remembers what's weighing on you and what you got past." />
      ) : null}
      {entries.length ? <View style={{ paddingVertical: 8 }}><Muted style={{ textAlign: "center" }}>The last 60 days are kept on this phone. Older entries stay on your server.</Muted></View> : null}
    </Screen>
  );
}
