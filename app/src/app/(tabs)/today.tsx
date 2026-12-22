import Feather from "@expo/vector-icons/Feather";
import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { ItemRow } from "../../components/ItemRow";
import { BoardTodayCard } from "../../components/BoardTodayCard";
import { Body, Button, Card, H1, H2, H3, Label, Mono, Muted, PillarDot, Row, Screen } from "../../components/ui";
import { ProfileButton } from "../../components/ProfileButton";
import { NewYearPrompt } from "../../components/NewYearPrompt";
import { journeyYear } from "../../lib/newYear";
import { yearApi, type JourneyState } from "../../lib/newYearApi";
import { markDone } from "../../lib/actions";
import { api } from "../../lib/api";
import { eventsBetween, type CalEvent } from "../../lib/calendar";
import { useCached, useNow } from "../../lib/hooks";
import { addDaysYmd, conflicts, dayModeCopy, greeting, hhmm, minutesFree, ymd } from "../../lib/logic";
import { call } from "../../lib/sync";
import { cachedItems } from "../../lib/db";
import { font, PILLAR_LABEL, useTheme } from "../../lib/theme";
import type { Item, Season, Today as TodayT, Week } from "../../lib/types";
import { updateTodayWidget } from "../../widgets/update";

/** After this hour the evening link reads "Close the day" instead of sitting quietly at the bottom. */
const EVENING = 20;

/** When an item happens today, for ordering it among calendar events. Untimed items sort last. */
function itemAt(i: Item): Date | null {
  const s = i.event_start ?? i.remind_at;
  return s ? new Date(s) : null;
}

type Row_ = { key: string; at: Date | null; event?: CalEvent; item?: Item; clash?: boolean };

/**
 * Today, in at most five blocks and in the order you need them: what slipped (only if anything did),
 * now and next (calendar and due things in one timeline), focus, coming up this week, then a short
 * row of tools. Everything else lives one tap away.
 */
export default function Today() {
  const t = useTheme();
  const now = useNow(60_000);
  const { data, loading, offline, refresh, setData } = useCached<TodayT>("today", () => api.today(), ["today"]);
  const season = useCached<{ season: Season | null }>("seasonWrap", () => api.season());
  const week = useCached<Week>("week", () => api.week(), ["items", "week"]);
  const unsorted = useCached<{ items: Item[] }>("unsorted", () => api.unsorted(), ["items", "today"]);
  // The New Year journey: a pop-up once a day until done, and a card on top while it is open (15 Dec to 31 Jan).
  const yearJ = useCached<JourneyState | null>("yearJourney", () => (journeyYear(ymd(new Date())) ? yearApi.journey() : Promise.resolve(null)), ["year"]);
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [showWeek, setShowWeek] = useState(false);

  // Today plus the next six days in one read; Today's timeline takes today's part.
  useEffect(() => {
    const s = new Date(now); s.setHours(0, 0, 0, 0);
    const e = new Date(s); e.setDate(e.getDate() + 7);
    void eventsBetween(s, e).then(setEvents).catch(() => setEvents([]));
  }, [now.getHours(), data?.today]);
  useEffect(() => { if (data) void updateTodayWidget(data); }, [data]);

  // Today's things with a place, plus calendar events with an address still ahead: the Route button shows when there are any.
  const todayYmd = ymd(now);
  const stopsToday = cachedItems().filter((i) => i.place_id && (i.status === "active" || i.status === "doing")
    && ((i.due_date && i.due_date <= todayYmd && i.type !== "event") || [i.remind_at, i.event_start].some((s) => s && ymd(new Date(s)) === todayYmd))).length
    + events.filter((e) => !e.allDay && e.location && e.end > now && ymd(e.start) === todayYmd).length;

  if (!data) {
    return (
      <Screen inTabs>
        <Row style={{ justifyContent: "space-between", marginTop: 8 }}><H1 style={{ flex: 1 }}>{greeting(now)}</H1><ProfileButton /></Row>
        <Muted>{offline ? "Offline. Today will load when you're back online." : "Loading your day…"}</Muted>
      </Screen>
    );
  }

  const today = ymd(now);
  const day = season.data?.season?.day ?? { workEnd: "19:00", shutdown: "21:30" };
  const dayEnd = new Date(now); const [eh, em] = (day.shutdown ?? "21:30").split(":").map(Number); dayEnd.setHours(eh ?? 21, em ?? 30, 0, 0);
  const todays = events.filter((e) => ymd(e.start) === today);
  const free = minutesFree(todays, now, dayEnd);
  const clashes = conflicts(todays);
  const mvd = data.mode?.kind === "mvd";
  const evening = now.getHours() >= EVENING;
  const nonNeg = season.data?.season?.non_negotiables ?? [];
  const modeCopy = dayModeCopy(data.dayMode);

  // 1. What slipped: overdue things, things Magnus wasn't sure where to file, and the welcome-back note.
  const slipped = data.overdue ?? [];
  const slippedIds = new Set(slipped.map((i) => i.id));
  const unsure = unsorted.data?.items.length ?? 0;
  const toClose = slipped.length + unsure;
  const closeLine = [
    data.comingBack ? `You were away ${data.daysAway} days. Only today counts.` : null,
    [slipped.length && data.comingBack ? `${slipped.length} slipped` : null, unsure && (slipped.length || data.comingBack) ? `${unsure} to sort` : null].filter(Boolean).join(" · ") || null,
    toClose ? "One tap each." : null,
  ].filter(Boolean).join(" ");

  // 2. Now and next: today's events and due things in one list, by time.
  const todayDue = data.due.filter((i) => !slippedIds.has(i.id));
  const due = [...(mvd ? todayDue.slice(0, 3) : todayDue), ...data.resumed.filter((i) => !slippedIds.has(i.id))];
  const rows: Row_[] = [
    ...todays.filter((e) => e.allDay || e.end > now).map((e): Row_ => ({
      key: `e${e.id}`, at: e.allDay ? null : e.start, event: e, clash: clashes.some(([a, b]) => a.id === e.id || b.id === e.id),
    })),
    ...due.map((i): Row_ => ({ key: `i${i.id}`, at: itemAt(i), item: i })),
  ].sort((a, b) => {
    if (!!a.event?.allDay !== !!b.event?.allDay) return a.event?.allDay ? -1 : 1;
    if (!a.at || !b.at) return a.at ? -1 : b.at ? 1 : 0;
    return a.at.getTime() - b.at.getTime();
  });
  const next = todays.find((e) => !e.allDay && e.start > now);

  // 4. Coming up: the next six days, folded to one line each.
  const itemDay = (i: Item) => (i.event_start ? ymd(new Date(i.event_start)) : i.remind_at ? ymd(new Date(i.remind_at)) : i.due_date);
  const days = Array.from({ length: 6 }, (_, n) => addDaysYmd(today, n + 1)).map((d) => ({
    d,
    evs: events.filter((e) => ymd(e.start) === d),
    its: (week.data?.coming ?? []).filter((i) => itemDay(i) === d),
  }));
  const busyDays = days.filter((x) => x.evs.length || x.its.length);
  const waiting = week.data?.waiting ?? [];
  const dayName = (d: string) => {
    if (d === addDaysYmd(today, 1)) return "Tomorrow";
    const [y, m, dd] = d.split("-").map(Number);
    return new Date(y!, m! - 1, dd!).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  };

  async function endMode() {
    if (!data?.mode) return;
    await call({ method: "POST", path: `/v1/modes/${data.mode.id}/end` });
    void refresh();
  }

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <Row style={{ justifyContent: "space-between", marginTop: 8 }}>
        <View style={{ flex: 1 }}>
          <Muted>
            {now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}
            {data.healthScore != null && modeCopy ? ` · ${modeCopy.label} day` : ""}
            {offline ? " · offline" : ""}
          </Muted>
          <H1>{greeting(now)}</H1>
        </View>
        <Pressable onPress={() => router.push("/ask")} hitSlop={10} accessibilityRole="button" accessibilityLabel="Ask: search everything"
          style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" }}>
          <Feather name="search" size={22} color={t.ink} />
        </Pressable>
        <ProfileButton />
      </Row>
      <NewYearPrompt state={yearJ.data} />
      {yearJ.data?.year && journeyYear(today) && !["done", "skipped"].includes(yearJ.data.review?.status ?? "") ? (
        <Card edge={t.action} onPress={() => router.push("/new-year")} style={{ backgroundColor: t.dark ? "#2A2414" : "#FFF6E0" }}>
          <Row>
            <View style={{ flex: 1, gap: 2 }}>
              <Label color={t.action === "#161A17" ? t.pillar.wealth : t.action}>✦ New year</Label>
              <H3>Close out {yearJ.data.year - 1}, set up {yearJ.data.year}</H3>
              <Muted>Look back, pick your goals, make them hold. About 8 min.</Muted>
            </View>
            <Feather name="arrow-right" size={22} color={t.ink} />
          </Row>
        </Card>
      ) : null}

      {/* 1. Catch up: only when something needs you. */}
      {toClose || data.comingBack ? (
        <Card edge={t.action} onPress={() => router.push("/catch-up")}>
          <Row>
            <View style={{ flex: 1, gap: 2 }}>
              <H3>{data.comingBack ? `Welcome back` : slipped.length ? `${slipped.length === 1 ? "1 thing" : `${slipped.length} things`} slipped` : `${unsure} to sort`}</H3>
              <Muted>{closeLine}</Muted>
            </View>
            <Feather name="chevron-right" size={18} color={t.ink} />
          </Row>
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

      {/* 2. Now and next. */}
      <View style={{ gap: 6 }}>
        <Row style={{ justifyContent: "space-between" }}>
          <H2>Now and next</H2>
          <Muted>
            {clashes.length ? <Text style={{ fontFamily: font.bodySemi, color: t.critical }}>{clashes.length} clash{clashes.length > 1 ? "es" : ""} · </Text> : null}
            {free > 0 ? `${free >= 120 ? `${Math.floor(free / 60)}h` : `${free} min`} free${next ? ` till ${hhmm(next.start)}` : ""}` : "In an event"}
          </Muted>
        </Row>
        <Card>
          {rows.length ? rows.map((r) => r.event ? (
            <Row key={r.key} gap={12} style={{ paddingVertical: 6 }}>
              <Mono style={{ width: 48 }}>{r.event.allDay ? "all day" : hhmm(r.event.start)}</Mono>
              <View style={{ width: 3, alignSelf: "stretch", borderRadius: 2, backgroundColor: r.clash ? t.critical : r.event.color }} />
              <View style={{ flex: 1 }}>
                <Body numberOfLines={1}>{r.event.title}</Body>
                {r.event.location || r.clash ? <Muted numberOfLines={1}>{[r.clash ? "Overlaps another event" : null, r.event.location].filter(Boolean).join(" · ")}</Muted> : null}
              </View>
            </Row>
          ) : <ItemRow key={r.key} item={r.item!} onCheck={() => void markDone(r.item!)} />)
            : <Muted>Nothing else today. Say anything into the bar below and it's handled.</Muted>}
        </Card>
      </View>

      {/* 3. Focus (non-negotiables on a minimum viable day). */}
      {mvd && nonNeg.length ? (
        <Card>
          <Label>Non-negotiables</Label>
          {nonNeg.map((n, i) => <Row key={i}><PillarDot pillar={n.pillar ?? null} /><Body>{n.title}</Body></Row>)}
        </Card>
      ) : data.focus.length ? (
        <View style={{ gap: 6 }}>
          <Row style={{ justifyContent: "space-between" }}>
            <H2>Focus</H2>
            <Pressable onPress={() => router.push("/goals")} hitSlop={10}><Muted>Goals</Muted></Pressable>
          </Row>
          <Card>
            {data.focus.map((g) => {
              const item = data.focusItems.find((i) => i.goal_id === g.id);
              return item ? <ItemRow key={g.id} item={item} onCheck={() => void markDone(item)} right={<PillarDot pillar={g.pillar} />} /> : (
                <Row key={g.id} gap={12} style={{ paddingVertical: 10 }}>
                  <PillarDot pillar={g.pillar} />
                  <View style={{ flex: 1 }}>
                    <Body numberOfLines={1}>{g.title}</Body>
                    <Muted>{PILLAR_LABEL[g.pillar]} · no next step yet</Muted>
                  </View>
                </Row>
              );
            })}
          </Card>
        </View>
      ) : null}

      {!mvd ? <BoardTodayCard /> : null}

      {!data.focus.length && !data.setupDone ? (
        <Card onPress={() => router.push("/goals")}>
          <H3>Set your season</H3>
          <Muted>Seven quick steps: north star, pillar order, one focus each. Makes What now? much smarter.</Muted>
        </Card>
      ) : null}

      {/* 4. Coming up: the rest of the week, folded. */}
      {busyDays.length || waiting.length ? (
        <View style={{ gap: 6 }}>
          <Pressable onPress={() => setShowWeek(!showWeek)} accessibilityRole="button" accessibilityState={{ expanded: showWeek }}>
            <Row style={{ justifyContent: "space-between" }}>
              <H2>Coming up</H2>
              <Feather name={showWeek ? "chevron-up" : "chevron-down"} size={20} color={t.muted} />
            </Row>
          </Pressable>
          <Card>
            {showWeek ? (
              <>
                {busyDays.map((x) => (
                  <View key={x.d} style={{ gap: 2, paddingVertical: 4 }}>
                    <Label>{dayName(x.d)}</Label>
                    {x.evs.map((e) => (
                      <Row key={e.id} gap={12} style={{ paddingVertical: 2 }}>
                        <Mono style={{ width: 48 }}>{e.allDay ? "all day" : hhmm(e.start)}</Mono>
                        <View style={{ width: 3, height: 18, borderRadius: 2, backgroundColor: e.color }} />
                        <Body style={{ flex: 1 }} numberOfLines={1}>{e.title}</Body>
                      </Row>
                    ))}
                    {x.its.map((i) => <ItemRow key={i.id} item={i} onCheck={() => void markDone(i)} />)}
                  </View>
                ))}
                {waiting.length ? (
                  <View style={{ gap: 2, paddingVertical: 4 }}>
                    <Label>Waiting on</Label>
                    {waiting.map((i) => <ItemRow key={i.id} item={i} />)}
                  </View>
                ) : null}
              </>
            ) : (
              <Pressable onPress={() => setShowWeek(true)}>
                {busyDays.slice(0, 3).map((x) => (
                  <Row key={x.d} gap={12} style={{ paddingVertical: 3 }}>
                    <Mono style={{ width: 92 }}>{dayName(x.d)}</Mono>
                    <Body style={{ flex: 1 }} numberOfLines={1}>{[...x.evs.map((e) => e.title), ...x.its.map((i) => i.title)].join(" · ")}</Body>
                  </Row>
                ))}
                {busyDays.length > 3 || waiting.length ? (
                  <Muted>{[busyDays.length > 3 ? `${busyDays.length - 3} more day${busyDays.length - 3 > 1 ? "s" : ""}` : null, waiting.length ? `${waiting.length} waiting on` : null].filter(Boolean).join(" · ")}</Muted>
                ) : null}
              </Pressable>
            )}
          </Card>
        </View>
      ) : null}

      {/* 5. Tools: one short row. */}
      <Row gap={8}>
        <Tool icon="compass" label="What now?" primary onPress={() => router.push({ pathname: "/what-now", params: { free: String(free) } })} />
        <Tool icon="clock" label="Pomodoro" onPress={() => router.push("/focus")} />
      </Row>
      <Row gap={8}>
        <Tool icon="cloud-drizzle" label={data.mode ? "Change mode" : "Rough day?"} quiet onPress={() => router.push("/modes")} />
        {now.getDay() === 0
          ? <Tool icon="wind" label="Sunday sweep" quiet={!evening && now.getHours() < 17} onPress={() => router.push("/sweep")} />
          : <Tool icon="moon" label="Close the day" quiet={!evening} onPress={() => router.push("/catch-up")} />}
      </Row>
      <Row gap={8}>
        <Tool icon="layers" label="On my mind" quiet onPress={() => router.push("/mind")} />
        {stopsToday ? <Tool icon="map" label={`Route · ${stopsToday}`} quiet onPress={() => router.push("/route")} /> : null}
        {now.getDay() === 0 ? <Tool icon="moon" label="Close the day" quiet onPress={() => router.push("/catch-up")} /> : null}
      </Row>
      {offline ? <Pressable onPress={() => Alert.alert("Offline", "Showing your last saved day. Captures are kept and sent when you're back online.")}><Muted>Showing saved copy</Muted></Pressable> : null}
    </Screen>
  );
}

/** A square-ish button with a clear icon over its name. */
function Tool({ icon, label, onPress, primary, quiet }: {
  icon: React.ComponentProps<typeof Feather>["name"]; label: string; onPress: () => void; primary?: boolean; quiet?: boolean;
}) {
  const t = useTheme();
  const fg = primary ? t.actionInk : quiet ? t.muted : t.ink;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label}
      style={({ pressed }) => ({
        flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, minHeight: quiet ? 40 : 52, borderRadius: 14,
        backgroundColor: primary ? t.action : quiet ? "transparent" : t.sunk, borderWidth: quiet ? 1 : 0, borderColor: t.line, opacity: pressed ? 0.8 : 1,
      })}>
      <Feather name={icon} size={quiet ? 16 : 20} color={fg} />
      <Text style={{ fontFamily: font.bodySemi, fontSize: quiet ? 14 : 15, color: fg }}>{label}</Text>
    </Pressable>
  );
}
