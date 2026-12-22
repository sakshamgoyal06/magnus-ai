import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { RefreshControl, View } from "react-native";
import { Icon } from "../../components/Icon";
import { ItemRow } from "../../components/ItemRow";
import { Body, Button, Card, H1, H2, Label, Mono, Muted, PillarMark, ProgressBar, Row, Screen } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { markDone } from "../../lib/actions";
import { api } from "../../lib/api";
import { eventsBetween, type CalEvent } from "../../lib/calendar";
import { useCached } from "../../lib/hooks";
import { addDaysYmd, hhmm, ymd } from "../../lib/logic";
import { PILLAR_LABEL, PILLARS, useTheme } from "../../lib/theme";
import type { Goal, Item, Season, Week as WeekT } from "../../lib/types";

export default function Week() {
  const t = useTheme();
  const { data, loading, offline, refresh } = useCached<WeekT>("week", () => api.week(), ["items", "week"]);
  const goals = useCached<{ goals: Goal[]; season: Season | null }>("goals", () => api.goals());
  const [events, setEvents] = useState<CalEvent[]>([]);

  useEffect(() => {
    const s = new Date(); s.setHours(0, 0, 0, 0);
    const e = new Date(s); e.setDate(e.getDate() + 7);
    void eventsBetween(s, e).then(setEvents).catch(() => {});
  }, [data?.start]);

  const today = ymd(new Date());
  const days = Array.from({ length: 7 }, (_, n) => addDaysYmd(today, n));
  const itemDay = (i: Item) => i.event_start ? ymd(new Date(i.event_start)) : i.remind_at ? ymd(new Date(i.remind_at)) : i.due_date;
  const focusGoals = (goals.data?.goals ?? []).filter((g) => g.status === "focus");
  const minutes = (p: string) => data?.focus.find((f) => f.pillar === p)?.minutes ?? 0;
  const maxMin = Math.max(60, ...PILLARS.map(minutes));

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <H1>Week</H1>
        <Row gap={12}><Button small kind="secondary" title="Goals" onPress={() => router.push("/goals")} /><ProfileButton /></Row>
      </Row>
      {offline ? <Muted>Offline · showing saved copy</Muted> : null}

      {focusGoals.length ? (
        <Card>
          <Label>This season's focus</Label>
          {focusGoals.map((g) => (
            <View key={g.id} style={{ gap: 4 }}>
              <Row><PillarMark pillar={g.pillar} /><Body style={{ flex: 1 }}>{g.title}</Body>{g.target ? <Mono>{g.current ?? 0}/{g.target}{g.unit ? ` ${g.unit}` : ""}</Mono> : null}</Row>
              {g.target ? <ProgressBar value={(g.current ?? 0) / g.target} color={t.pillar[g.pillar]} /> : null}
            </View>
          ))}
        </Card>
      ) : null}

      {days.map((d) => {
        const evs = events.filter((e) => ymd(e.start) === d);
        const its = (data?.coming ?? []).filter((i) => itemDay(i) === d);
        if (!evs.length && !its.length && d !== today) return null;
        const [y, m, dd] = d.split("-").map(Number);
        const label = d === today ? "Today" : d === addDaysYmd(today, 1) ? "Tomorrow" : new Date(y!, m! - 1, dd!).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" });
        return (
          <View key={d} style={{ gap: 6 }}>
            <H2>{label}</H2>
            <Card>
              {evs.map((e) => (
                <Row key={e.id} gap={12} style={{ paddingVertical: 2 }}>
                  <Mono style={{ width: 48 }}>{e.allDay ? "all day" : hhmm(e.start)}</Mono>
                  <Icon name="calendar-dots" size={18} color={t.muted} />
                  <Body style={{ flex: 1 }} numberOfLines={1}>{e.title}</Body>
                </Row>
              ))}
              {its.map((i) => <ItemRow key={i.id} item={i} onCheck={() => void markDone(i)} />)}
              {!evs.length && !its.length ? <Muted>Open day.</Muted> : null}
            </Card>
          </View>
        );
      })}

      {data?.waiting.length ? (
        <View style={{ gap: 6 }}>
          <H2>Waiting on</H2>
          <Card>{data.waiting.map((i) => <ItemRow key={i.id} item={i} />)}</Card>
        </View>
      ) : null}

      <View style={{ gap: 6 }}>
        <H2>Last 7 days</H2>
        <Card>
          <Body>{data?.done.length ?? 0} things done.</Body>
          {PILLARS.map((p) => (
            <View key={p} style={{ gap: 4 }}>
              <Row><PillarMark pillar={p} /><Body style={{ flex: 1 }}>{PILLAR_LABEL[p]}</Body><Mono>{Math.round(minutes(p))} min focus</Mono></Row>
              <ProgressBar value={minutes(p) / maxMin} color={t.pillar[p]} />
            </View>
          ))}
        </Card>
      </View>
      <Button title="Sunday review" kind="secondary" onPress={() => router.push("/review")} />
    </Screen>
  );
}
