import { router } from "expo-router";
import React, { useState } from "react";
import { JournalCandidates } from "../components/JournalCandidates";
import { LooseEnds } from "../components/LooseEnds";
import { BackBar, Body, Button, Card, H1, Muted, Screen } from "../components/ui";
import { api } from "../lib/api";
import { useCached } from "../lib/hooks";
import { addDaysYmd, ymd } from "../lib/logic";
import type { Week } from "../lib/types";

/** From this hour what's still open today is offered too. */
const EVENING = 18;

/**
 * Catch up: one place to clear what slipped and what Magnus wasn't sure where to file. Any time of day;
 * the evening look back is Close the day (close-day.tsx).
 */
export default function CatchUp() {
  const now = new Date();
  const today = ymd(now);
  const [left, setLeft] = useState<number | null>(null);
  const week = useCached<Week>("week", () => api.week(), ["items", "week"]);
  const tomorrowFirst = (week.data?.coming ?? []).find((i) => (i.due_date ?? (i.remind_at ? ymd(new Date(i.remind_at)) : null)) === addDaysYmd(today, 1));
  return (
    <Screen header={<BackBar />}>
      <H1>Catch up</H1>
      <Muted>One tap each, and they're off your mind.</Muted>
      <LooseEnds day={today} evening={now.getHours() >= EVENING} onLeft={setLeft} />
      <JournalCandidates />
      {left === 0 ? (
        <>
          <Card>
            <Body>That's it. Nothing is waiting on you.</Body>
            {tomorrowFirst ? <Muted>Tomorrow starts with: {tomorrowFirst.title}</Muted> : null}
          </Card>
          <Button title="Done" onPress={() => router.back()} />
        </>
      ) : null}
    </Screen>
  );
}
