import { router } from "expo-router";
import React, { useState } from "react";
import { TripSheet } from "../components/TripSheet";
import { BackBar, Button, Empty, Few, H1, Muted, NavRow, Panel, Screen } from "../components/ui";
import { closingDay } from "../lib/evening";
import { api } from "../lib/api";
import { tripWhen, type PlannedTrip } from "../lib/learn";
import { useCached } from "../lib/hooks";
import { spanLabel, weekTitle, type Shelf } from "../lib/weekBook";
import { bookApi } from "../lib/weekBookApi";

/** Every week and trip there is a page for. */
export default function Weeks() {
  const { data, offline, error } = useCached<Shelf>("journal.shelf", () => bookApi.shelf(), ["journal"]);
  const planned = useCached<{ trips: PlannedTrip[] }>("trips", () => api.trips(), ["trips"]);
  const [making, setMaking] = useState(false);
  const today = closingDay(new Date());
  return (
    <Screen header={<BackBar />}>
      <H1>Weeks and trips</H1>
      {!data ? <Muted>{offline ? "You're offline. This opens once you're back." : error ?? "Loading…"}</Muted> : null}
      {data ? (
        <Panel tone="mind" icon="airplane-tilt" title="Trips" line={data.trips.length || planned.data?.trips.length ? null : "Magnus makes a page when you write about being away. You can make one for any days, too."}>
          {(planned.data?.trips ?? []).map((x) => <NavRow key={x.id} icon="airplane-tilt" tone="mind" label={x.place} line={["Coming up", tripWhen(x, today)].filter(Boolean).join(" · ")} onPress={() => router.push(`/trip-plan/${x.id}`)} />)}
          {data.trips.length ? <Few items={data.trips} max={6}>{(x) => <NavRow key={x.id} icon="map-pin" tone="mind" label={x.title} line={spanLabel(x.from, x.to)} onPress={() => router.push(`/trip/${x.id}`)} />}</Few> : null}
          <Button small kind="secondary" icon="plus" title="Make a trip page" onPress={() => setMaking(true)} />
        </Panel>
      ) : null}
      {data?.weeks.length ? (
        <Panel tone="mind" icon="calendar-dots" title="Weeks">
          <Few items={data.weeks} max={8}>{(w) => {
            const title = weekTitle(w, today), span = spanLabel(w.from, w.to);
            return <NavRow key={w.to} icon="notebook" tone="mind" label={title} line={title === span ? null : span} onPress={() => router.push(`/week-of/${w.to}`)} />;
          }}</Few>
        </Panel>
      ) : data ? <Empty icon="notebook" title="Your first week shows up here" line="Write on a couple of days and this page puts them together." /> : null}
      <TripSheet open={making} onClose={() => setMaking(false)} onSaved={(t) => { setMaking(false); router.push(`/trip/${t.id}`); }} />
    </Screen>
  );
}
