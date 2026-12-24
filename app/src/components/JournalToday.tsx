import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import React from "react";
import { Pressable, Text, View } from "react-native";
import { useTopic } from "../lib/bus";
import { closedDay, dayApi, eveningNudge, type Closing } from "../lib/day";
import { closingDay, digestLine, howItsGoing, isEvening } from "../lib/evening";
import { useCached } from "../lib/hooks";
import { entryDay, journal, localEntries, moodDays, moodIcon, moodLabel } from "../lib/journal";
import { rupees } from "../lib/spends";
import { font, useTheme } from "../lib/theme";
import { Icon, MagnusMark } from "./Icon";
import { Body, Button, Card, H2, H3, Muted, Row } from "./ui";

/** Is it time to close the day, and has it been? Works offline from what the phone knows. */
export function useClosing(now: Date) {
  useTopic("journal", "today");
  const { data } = useCached<{ closings: Closing[] }>("day.closings", () => dayApi.closings(), ["journal"]);
  const day = closingDay(now);
  const closing = data?.closings.find((c) => c.day === day) ?? null;
  return { day, closing, closed: !!closing || closedDay() === day, evening: isEvening(now, eveningNudge()) };
}

/**
 * Closing the day, near the top of Today in the evening. Once it's closed, what Magnus said about it.
 */
export function CloseDayCard({ now }: { now: Date }) {
  const t = useTheme();
  const { closing, closed, evening } = useClosing(now);
  if (!evening) return null;
  if (closed) {
    return (
      <Card onPress={() => router.push("/close-day")}>
        <Row gap={10}><Icon name="moon-stars" size={22} color={t.ink} /><H3 style={{ flex: 1 }}>The day is closed</H3>{closing?.mood != null ? <Icon name={moodIcon(closing.mood)} size={20} /> : null}</Row>
        <Body numberOfLines={4}>{closing?.review ?? "Saved. Magnus will read it when you're back online."}</Body>
        {closing ? <Muted>{digestLine(closing.digest, rupees)}</Muted> : null}
      </Card>
    );
  }
  return (
    <Pressable onPress={() => router.push("/close-day")} accessibilityRole="button" accessibilityLabel="Close the day"
      style={({ pressed }) => ({ backgroundColor: t.action, borderRadius: 24, padding: 18, overflow: "hidden", opacity: pressed ? 0.88 : 1 })}>
      <View pointerEvents="none" style={{ position: "absolute", right: -18, bottom: -30, opacity: 0.08 }}><Icon name="moon-stars" size={150} color={t.actionInk} /></View>
      <Row gap={8}><Icon name="moon-stars" size={20} color={t.actionInk} /><Text style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 15, color: t.actionInk }}>About 3 minutes</Text></Row>
      <Text style={{ fontFamily: font.headingBold, fontSize: 25, lineHeight: 32, letterSpacing: -0.4, color: t.actionInk, marginTop: 10 }}>Close the day</Text>
      <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 21, color: t.actionInk, marginTop: 2, marginRight: 72 }}>Look back at what you did, say how it was, and Magnus answers.</Text>
    </Pressable>
  );
}

/** The journal on Today: how it's going, one tap to log a mood, and what you last said today. */
export function JournalToday({ now }: { now: Date }) {
  const t = useTheme();
  useTopic("journal");
  const { day, closed, evening } = useClosing(now);
  const entries = localEntries(120);
  const { count } = howItsGoing(moodDays(entries), now);
  const latest = entries.find((e) => entryDay(e) === day) ?? null;
  // At night the big card above does this job.
  if (evening && !latest && !closed) return null;
  const entry = latest?.view?.entry;
  const mood = entry?.mood ?? latest?.mood ?? null;
  const said = entry?.summary ?? latest?.words;

  return (
    <View style={{ gap: 6 }}>
      <Pressable onPress={() => router.navigate("/journal")} hitSlop={10} accessibilityRole="button" accessibilityLabel="Journal">
        <Row style={{ justifyContent: "space-between" }}>
          <H2>Journal</H2>
          <Row gap={4}><Muted>{count ? `${count} of the last 14 days` : "Open"}</Muted><Icon name="caret-right" size={14} color={t.muted} /></Row>
        </Row>
      </Pressable>
      {latest ? (
        <Card onPress={() => router.navigate("/journal")}>
          <Row gap={10} style={{ alignItems: "flex-start" }}>
            <Icon name={mood == null ? "notebook" : moodIcon(mood)} size={22} style={{ marginTop: 1 }} />
            <H3 style={{ flex: 1 }} numberOfLines={2}>{said ?? `Feeling ${moodLabel(mood).toLowerCase()}`}</H3>
          </Row>
          {latest.state === "sending" && latest.words ? <Muted>Magnus is reading it…</Muted> : entry?.reply ? (
            <Row gap={10} style={{ alignItems: "flex-start" }}><View style={{ width: 22, alignItems: "center", marginTop: 3 }}><MagnusMark size={16} /></View><Body style={{ flex: 1 }} numberOfLines={3}>{entry.reply}</Body></Row>
          ) : null}
          <Row gap={8}>
            <Button small kind="secondary" icon="microphone" title={latest.kind === "mood" ? "Say why" : "Add more"} onPress={() => router.navigate({ pathname: "/journal", params: { voice: "1" } })} />
            <Button small kind="ghost" title="Write" onPress={() => router.navigate({ pathname: "/journal", params: { write: "1" } })} />
          </Row>
        </Card>
      ) : (
        <Card style={{ gap: 12 }}>
          <Row gap={12}>
            <H3 style={{ flex: 1 }}>How's today going?</H3>
            <Button small kind="secondary" icon="microphone" title="Talk" onPress={() => router.navigate({ pathname: "/journal", params: { voice: "1" } })} />
          </Row>
          <Row gap={6}>
            {[-2, -1, 0, 1, 2].map((m) => (
              <Pressable key={m} onPress={() => { void Haptics.selectionAsync(); void journal({ kind: "mood", mood: m }); }} accessibilityRole="button" accessibilityLabel={`Mood ${moodLabel(m)}`}
                style={({ pressed }) => ({ flex: 1, alignItems: "center", justifyContent: "center", minHeight: 52, borderRadius: 14, backgroundColor: pressed ? t.raised : t.sunk })}>
                <Icon name={moodIcon(m)} size={26} />
              </Pressable>
            ))}
          </Row>
        </Card>
      )}
    </View>
  );
}
