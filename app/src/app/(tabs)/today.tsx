import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { ItemRow } from "../../components/ItemRow";
import { ReflectionCard } from "../../components/Journal";
import { SpendsCard } from "../../components/SpendsCard";
import { UnsortedTray } from "../../components/UnsortedTray";
import { JournalCandidates } from "../../components/JournalCandidates";
import { Big, Body, Button, Card, H1, H2, H3, Label, Mono, Muted, PillarDot, Row, Screen } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { markDone } from "../../lib/actions";
import { api } from "../../lib/api";
import { todaysEvents, type CalEvent } from "../../lib/calendar";
import { journalApi, type Reflection } from "../../lib/journal";
import { useCached, useNow } from "../../lib/hooks";
import { conflicts, dayModeCopy, greeting, hhmm, minutesFree } from "../../lib/logic";
import { call } from "../../lib/sync";
import { font, PILLAR_LABEL, useTheme } from "../../lib/theme";
import type { Season, Today as TodayT } from "../../lib/types";
import { updateTodayWidget } from "../../widgets/update";

export default function Today() {
  const t = useTheme();
  const now = useNow(60_000);
  const { data, loading, offline, refresh, setData } = useCached<TodayT>("today", () => api.today(), ["today"]);
  const season = useCached<{ season: Season | null }>("seasonWrap", () => api.season());
  const [events, setEvents] = useState<CalEvent[]>([]);
  const reflection = useCached<{ reflection: Reflection | null }>("journal.reflection", () => journalApi.reflection(), ["journal"]);

  useEffect(() => { void todaysEvents(now).then(setEvents).catch(() => setEvents([])); }, [now.getHours(), data?.today]);
  useEffect(() => { if (data) void updateTodayWidget(data); }, [data]);

  const day = season.data?.season?.day ?? { workEnd: "19:00", shutdown: "21:30" };
  const dayEnd = new Date(now); const [eh, em] = (day.shutdown ?? "21:30").split(":").map(Number); dayEnd.setHours(eh ?? 21, em ?? 30, 0, 0);
  const free = minutesFree(events, now, dayEnd);
  const clashes = conflicts(events);
  const upcoming = events.filter((e) => e.allDay || e.end > now);
  const mvd = data?.mode?.kind === "mvd";
  const evening = now.getHours() >= 20;
  const sunday = now.getDay() === 0;

  async function tapScore(tap: "good" | "okay" | "low") {
    const score = { good: 80, okay: 62, low: 40 }[tap];
    const mode = score >= 75 ? "push" : score >= 50 ? "steady" : "recover";
    if (data) setData({ ...data, healthScore: score, dayMode: mode });
    await call({ method: "POST", path: "/v1/day/score", json: { tap } });
    void refresh();
  }

  async function endMode() {
    if (!data?.mode) return;
    await call({ method: "POST", path: `/v1/modes/${data.mode.id}/end` });
    void refresh();
  }

  if (!data) {
    return (
      <Screen inTabs>
        <Row style={{ justifyContent: "space-between", marginTop: 8 }}><H1 style={{ flex: 1 }}>{greeting(now)}</H1><ProfileButton /></Row>
        <Muted>{offline ? "Offline. Today will load when you're back online." : "Loading your day…"}</Muted>
      </Screen>
    );
  }

  const modeCopy = dayModeCopy(data.dayMode);
  const nonNeg = season.data?.season?.non_negotiables ?? [];
  // What slipped lives on Catch up, so Today only shows today (older servers send no overdue list).
  const slipped = data.overdue ?? [];
  const slippedIds = new Set(slipped.map((i) => i.id));
  const todayDue = data.due.filter((i) => !slippedIds.has(i.id));
  const due = mvd ? todayDue.slice(0, 3) : todayDue;

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <View style={{ flex: 1 }}>
          <Muted>{now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}{offline ? " · offline" : ""}</Muted>
          <H1>{greeting(now)}</H1>
        </View>
        <ProfileButton />
      </Row>
      {data.northStar ? <Body style={{ color: t.muted, fontStyle: "italic" }}>“{data.northStar}”</Body> : null}

      {reflection.data?.reflection ? (
        <ReflectionCard r={reflection.data.reflection} onDone={() => reflection.setData({ reflection: null })} />
      ) : null}

      <UnsortedTray />
      <JournalCandidates evening />

      {data.comingBack ? (
        <Card edge={t.pillar.joy}>
          <H3>Welcome back</H3>
          <Muted>You were away {data.daysAway} days. Only today counts. Older todos moved to Someday for Sunday.</Muted>
        </Card>
      ) : null}

      {data.mode ? (
        <Card edge={t.muted}>
          <Row>
            <View style={{ flex: 1 }}>
              <H3>{data.mode.label}{data.mode.kind !== "mvd" ? ` until ${data.mode.ends_on}` : ""}</H3>
              <Muted>{mvd ? `Just the non-negotiables and three things.${data.mvdStreak > 1 ? ` Day ${data.mvdStreak} of 28.` : ""}` : "Some things are paused. They come back on their own."}</Muted>
            </View>
            <Button small kind="secondary" title="End" onPress={() => void endMode()} />
          </Row>
        </Card>
      ) : null}

      {data.healthScore == null ? (
        <Card>
          <Label>How's the body today?</Label>
          <Muted>No score from the health app yet. One tap sets the day's pace.</Muted>
          <Row gap={8}>
            <Button title="Good" kind="secondary" style={{ flex: 1 }} onPress={() => void tapScore("good")} />
            <Button title="Okay" kind="secondary" style={{ flex: 1 }} onPress={() => void tapScore("okay")} />
            <Button title="Low" kind="secondary" style={{ flex: 1 }} onPress={() => void tapScore("low")} />
          </Row>
        </Card>
      ) : (
        <Card edge={t.pillar.health}>
          <Row gap={16}>
            <Big color={t.pillar.health}>{data.healthScore}</Big>
            <View style={{ flex: 1 }}>
              <Label>{modeCopy?.label ?? "Health"} day</Label>
              <Body>{modeCopy?.line}</Body>
            </View>
          </Row>
        </Card>
      )}

      <SpendsCard />

      <Row gap={8}>
        <Button title="What now?" icon="→" onPress={() => router.push({ pathname: "/what-now", params: { free: String(free) } })} style={{ flex: 2 }} />
        <Button title="Pomodoro" kind="secondary" onPress={() => router.push("/focus")} style={{ flex: 1 }} />
      </Row>
      <Muted>{free > 0 ? `${free >= 120 ? `${Math.floor(free / 60)}h` : `${free} min`} free${upcoming.find((e) => !e.allDay && e.start > now) ? ` until ${upcoming.find((e) => !e.allDay && e.start > now)!.title}` : ""}` : "In an event right now"}</Muted>

      {mvd && nonNeg.length ? (
        <Card>
          <Label>Non-negotiables</Label>
          {nonNeg.map((n, i) => <Row key={i}><PillarDot pillar={n.pillar ?? null} /><Body>{n.title}</Body></Row>)}
        </Card>
      ) : null}

      {!mvd && (data.focus.length || data.focusItems.length) ? (
        <View style={{ gap: 6 }}>
          <H2>Focus</H2>
          <Card>
            {data.focus.map((g) => {
              const item = data.focusItems.find((i) => i.goal_id === g.id);
              return (
                <View key={g.id} style={{ gap: 2, paddingVertical: 4 }}>
                  <Row><PillarDot pillar={g.pillar} /><Label>{PILLAR_LABEL[g.pillar]} · {g.title}</Label></Row>
                  {item ? <ItemRow item={item} onCheck={() => void markDone(item)} /> : <Muted style={{ paddingLeft: 16 }}>No next step yet. Say one into the bar below.</Muted>}
                </View>
              );
            })}
          </Card>
        </View>
      ) : null}

      {!data.focus.length && !data.setupDone ? (
        <Card onPress={() => router.push("/goals")}>
          <H3>Set your season</H3>
          <Muted>Seven quick steps: north star, pillar order, one focus each. Makes What now? much smarter.</Muted>
        </Card>
      ) : null}

      <View style={{ gap: 6 }}>
        <Row style={{ justifyContent: "space-between" }}>
          <H2>Calendar</H2>
          {clashes.length ? <Text style={{ fontFamily: font.bodySemi, color: t.critical }}>{clashes.length} clash{clashes.length > 1 ? "es" : ""}</Text> : null}
        </Row>
        <Card>
          {upcoming.length ? upcoming.map((e) => {
            const clash = clashes.some(([a, b]) => a.id === e.id || b.id === e.id);
            return (
              <Row key={e.id} gap={12} style={{ paddingVertical: 4 }}>
                <Mono style={{ width: 48 }}>{e.allDay ? "all day" : hhmm(e.start)}</Mono>
                <View style={{ width: 3, alignSelf: "stretch", borderRadius: 2, backgroundColor: clash ? t.critical : e.color }} />
                <View style={{ flex: 1 }}>
                  <Body numberOfLines={1}>{e.title}</Body>
                  {e.location || clash ? <Muted numberOfLines={1}>{[clash ? "Overlaps another event" : null, e.location].filter(Boolean).join(" · ")}</Muted> : null}
                </View>
              </Row>
            );
          }) : <Muted>Nothing else on the calendar today.</Muted>}
        </Card>
      </View>

      {slipped.length ? (
        <Card onPress={() => router.push("/catch-up")}>
          <Row>
            <Body style={{ flex: 1 }}>{slipped.length === 1 ? "1 thing slipped" : `${slipped.length} things slipped`}. Catch up in a minute.</Body>
            <Feather name="chevron-right" size={18} color={t.ink} />
          </Row>
        </Card>
      ) : null}

      <View style={{ gap: 6 }}>
        <H2>Due and reminders</H2>
        <Card>
          {due.length ? due.map((i) => <ItemRow key={i.id} item={i} onCheck={() => void markDone(i)} />) : <Muted>Nothing due. Nice.</Muted>}
        </Card>
      </View>

      {data.resumed.length ? (
        <View style={{ gap: 6 }}>
          <H2>Back from a pause</H2>
          <Card>{data.resumed.map((i) => <ItemRow key={i.id} item={i} onCheck={() => void markDone(i)} />)}</Card>
        </View>
      ) : null}

      <Row gap={8} style={{ flexWrap: "wrap" }}>
        {evening ? <Button small title="2-minute shutdown" onPress={() => router.push("/shutdown")} /> : null}
        {sunday ? <Button small title="Sunday review" onPress={() => router.push("/review")} /> : null}
        <Button small kind="secondary" title={data.mode ? "Change mode" : "Rough day? Pick a mode"} onPress={() => router.push("/modes")} />
        {!data.planApprovedAt && now.getHours() < 14 ? (
          <Button small kind="ghost" title="Plan looks right" onPress={() => void call({ method: "POST", path: "/v1/day/approve", json: {} }).then(() => refresh())} />
        ) : null}
        <Button small kind="ghost" title="Brain dump" onPress={() => router.push({ pathname: "/chat", params: { dump: "1" } })} />
      </Row>
      {loading && !data ? <Muted>Refreshing…</Muted> : null}
      {offline ? <Pressable onPress={() => Alert.alert("Offline", "Showing your last saved day. Captures are kept and sent when you're back online.")}><Muted>Showing saved copy</Muted></Pressable> : null}
    </Screen>
  );
}
