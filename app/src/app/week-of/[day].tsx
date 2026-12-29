import { router, useLocalSearchParams } from "expo-router";
import React from "react";
import { RefreshControl, View } from "react-native";
import { BookPage } from "../../components/BookPage";
import { BackBar, Button, H1, Muted, Screen } from "../../components/ui";
import { closingDay } from "../../lib/evening";
import { getKv } from "../../lib/db";
import { useCached } from "../../lib/hooks";
import { spanLabel, weekTitle, type Book, type Shelf } from "../../lib/weekBook";
import { bookApi } from "../../lib/weekBookApi";

/** One week, given back: your lines, your photos, who was there and what moved. */
export default function WeekOf() {
  const { day } = useLocalSearchParams<{ day: string }>();
  const { data, loading, offline, error, refresh } = useCached<Book>(`journal.week.${day}`, () => bookApi.week(day), ["journal"]);
  const w = getKv<Shelf>("journal.shelf")?.weeks.find((x) => x.to === day);
  const title = w ? weekTitle(w, closingDay(new Date())) : "The week";
  return (
    <Screen header={<BackBar />} refreshControl={<RefreshControl refreshing={loading && !!data} onRefresh={() => void refresh()} />}>
      <View>
        <H1>{title}</H1>
        {data && title !== spanLabel(data.from, data.to) ? <Muted>{spanLabel(data.from, data.to)}</Muted> : null}
      </View>
      {data ? <BookPage b={data} /> : <Muted>{offline ? "You're offline. This opens once you're back." : error ?? "Putting it together…"}</Muted>}
      {data ? <Button small kind="ghost" title="Other weeks and trips" onPress={() => router.push("/weeks")} style={{ alignSelf: "center" }} /> : null}
    </Screen>
  );
}
