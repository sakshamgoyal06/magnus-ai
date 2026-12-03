import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { MoodStrip } from "../components/Journal";
import { Body, Card, Empty, H1, H2, Label, Muted, Pill, Row, Screen } from "../components/ui";
import { useCached } from "../lib/hooks";
import { journalApi, moodColor, moodLabel, type Patterns as P } from "../lib/journal";
import { font, useTheme } from "../lib/theme";

const DOW = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** What tends to come with your good and low days, over the last 90 days. */
export default function Patterns() {
  const t = useTheme();
  const { data, loading, refresh } = useCached<P>("journal.patterns", () => journalApi.patterns(), ["journal"]);

  return (
    <Screen
      header={<Row style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Pressable onPress={() => router.back()} hitSlop={12}><Feather name="arrow-left" size={24} color={t.ink} /></Pressable></Row>}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}
    >
      <H1>Patterns</H1>
      {!data ? <Muted>Loading…</Muted> : !data.days.length ? (
        <Empty title="Patterns show up after a week or two" line="Journal on a few different days and this fills in." />
      ) : (
        <>
          <Card><Label>Last 14 days</Label><MoodStrip days={data.days} /></Card>

          {data.weekly ? (
            <Card edge={t.pillar.joy}><Label>This week</Label><Body>{data.weekly.text}</Body></Card>
          ) : null}

          {data.weekdays.length >= 3 ? (
            <>
              <H2>By day of the week</H2>
              <Card>
                <Row style={{ justifyContent: "space-between", alignItems: "flex-end", height: 110 }}>
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => {
                    const w = data.weekdays.find((x) => x.dow === d);
                    const h = w ? 12 + ((w.mood + 2) / 4) * 80 : 4;
                    return (
                      <View key={d} style={{ alignItems: "center", gap: 4, flex: 1 }}>
                        <View style={{ width: 18, height: h, borderRadius: 6, backgroundColor: w ? moodColor(w.mood, t.line) : t.line }} />
                        <Text style={{ fontFamily: font.body, fontSize: 11, color: t.muted }}>{DOW[d]}</Text>
                      </View>
                    );
                  })}
                </Row>
                <Muted>Bar height is the average mood that weekday.</Muted>
              </Card>
            </>
          ) : null}

          {data.best.length || data.low.length ? <H2>What comes with your days</H2> : null}
          {data.best.length ? (
            <Card>
              <Label>On good days</Label>
              {data.best.map((x) => <Row key={x.theme} style={{ justifyContent: "space-between" }}><Body>{x.theme}</Body><Pill text={`${moodLabel(Math.round(x.mood))} · ${x.days} days`} color={moodColor(x.mood, t.line)} /></Row>)}
            </Card>
          ) : null}
          {data.low.length ? (
            <Card>
              <Label>On low days</Label>
              {data.low.map((x) => <Row key={x.theme} style={{ justifyContent: "space-between" }}><Body>{x.theme}</Body><Pill text={`${moodLabel(Math.round(x.mood))} · ${x.days} days`} color={moodColor(x.mood, t.line)} /></Row>)}
            </Card>
          ) : null}

          <Card onPress={() => router.push("/threads")}>
            <Label>Threads</Label>
            <Body>{data.threads.open} on your mind · {data.threads.solved} got past</Body>
            {data.threads.avg_days != null ? <Muted>Things you got past took {data.threads.avg_days} days on average.</Muted> : null}
          </Card>
        </>
      )}
    </Screen>
  );
}
