import { router, useLocalSearchParams } from "expo-router";
import React, { useState } from "react";
import { Alert, RefreshControl, View } from "react-native";
import { BookPage } from "../../components/BookPage";
import { TripSheet } from "../../components/TripSheet";
import { BackBar, Button, H1, IconButton, Muted, Screen } from "../../components/ui";
import { useCached } from "../../lib/hooks";
import { daysBetween, spanLabel, type Book, type Trip } from "../../lib/weekBook";
import { bookApi } from "../../lib/weekBookApi";

/** A trip as one page. Magnus makes one when you write about being away; its name and days are yours to change. */
export default function TripScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, loading, offline, error, refresh } = useCached<{ trip: Trip; book: Book }>(`journal.trip.${id}`, () => bookApi.trip(id), ["journal"]);
  const [editing, setEditing] = useState(false);
  const [removed, setRemoved] = useState(false);
  const trip = data?.trip;

  const failed = (what: string) => (e: unknown) => Alert.alert(what, e instanceof Error ? e.message : String(e));
  const remove = () => void bookApi.removeTrip(id).then(() => setRemoved(true)).catch(failed("Couldn't remove it"));
  const restore = () => void bookApi.restoreTrip(id).then(() => setRemoved(false)).catch(failed("Couldn't bring it back"));

  if (removed) return (
    <Screen header={<BackBar />}>
      <H1>Page removed</H1>
      <Muted>What you wrote and your photos are still in your Journal.</Muted>
      <Button small kind="secondary" icon="arrow-counter-clockwise" title="Undo" onPress={restore} style={{ alignSelf: "flex-start" }} />
    </Screen>
  );
  const n = trip ? daysBetween(trip.from, trip.to) + 1 : 0;
  return (
    <Screen
      header={<BackBar right={trip ? <><IconButton icon="pencil-simple" label="Change the name or days" onPress={() => setEditing(true)} /><IconButton icon="trash" label="Remove this page" onPress={remove} /></> : null} />}
      refreshControl={<RefreshControl refreshing={loading && !!data} onRefresh={() => void refresh()} />}
    >
      {trip ? (
        <>
          <View><H1>{trip.title}</H1><Muted>{spanLabel(trip.from, trip.to)}, {n} {n === 1 ? "day" : "days"}</Muted></View>
          <BookPage b={data.book} />
          {trip.by === "magnus" ? <Muted style={{ textAlign: "center" }}>Magnus made this page from what you wrote.</Muted> : null}
        </>
      ) : <Muted>{offline ? "You're offline. This opens once you're back." : error ?? "Putting it together…"}</Muted>}
      <TripSheet open={editing} trip={trip} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void refresh(); }} />
    </Screen>
  );
}
