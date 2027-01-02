import { router } from "expo-router";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, Text, View } from "react-native";
import { Icon, Tile } from "../../components/Icon";
import { Check, itemIcon, ItemRow, itemSubtitle, TIME_COLUMN } from "../../components/ItemRow";
import { BoardTodayCard } from "../../components/BoardTodayCard";
import { PathCard } from "../../components/PathCard";
import { CloseDayCard, JournalToday } from "../../components/JournalToday";
import { Body, Button, Chip, Divider, Few, H1, IconButton, Label, Mono, Muted, NavRow, Notice, Panel, PillarMark, Row, Screen, Segments } from "../../components/ui";
import { DidStrip, openPlan, PlanInvite, PlanLine, usePlanChanges, Verdict } from "../../components/DayPlan";
import { ProfileButton } from "../../components/ProfileButton";
import { NewYearPrompt } from "../../components/NewYearPrompt";
import { journeyYear } from "../../lib/newYear";
import { yearApi, type JourneyState } from "../../lib/newYearApi";
import { markDone } from "../../lib/actions";
import { api } from "../../lib/api";
import { eventsBetween, type CalEvent } from "../../lib/calendar";
import { useCached, useNow } from "../../lib/hooks";
import { addDaysYmd, conflicts, dayModeCopy, doneForToday, greeting, hhmm, minutesFree, ymd } from "../../lib/logic";
import { call } from "../../lib/sync";
import { MODE_ICON } from "../../lib/icons/pick";
import { followMode } from "../../lib/modes";
import { modeLine, modeTitle } from "../../lib/modeText";
import { font, PILLAR_LABEL, PILLARS, tabular, useTheme } from "../../lib/theme";
import type { Goal, Item, Season, Today as TodayT, Week } from "../../lib/types";
import { cachedItems, getKv, setKv } from "../../lib/db";
import type { TodayRhythm } from "../../lib/rhythm";
import { dayTitle, invite, wantsPlan, type PlanRow } from "../../lib/plan";
import { usePlan } from "../../lib/planApi";
import { rhythmApi } from "../../lib/rhythmApi";
import { updateTodayWidget } from "../../widgets/update";

/** When an item happens today, for ordering it among calendar events. Untimed items sort last. */
function itemAt(i: Item): Date | null {
  const s = i.event_start ?? i.remind_at;
  return s ? new Date(s) : null;
}

const clockOn = (now: Date, t: string) => { const d = new Date(now); const [h, m] = t.split(":").map(Number); d.setHours(h ?? 0, m ?? 0, 0, 0); return d; };

type Row_ = { key: string; at: Date | null; event?: CalEvent; item?: Item; clash?: boolean; block?: TodayRhythm["blocks"][number]; /** When the plan has it ending. */ till?: Date; routine?: PlanRow };

/**
 * Today is five sections, each its own panel and colour: your day first (today, tomorrow and the week, one at
 * a time, with the plan and whether it fits), what needs you (only when something does), one focus per pillar, the journal, and a few ways out.
 * Each shows a few things and folds the rest, so a full day is no longer than a quiet one.
 */
export default function Today() {
  const t = useTheme();
  const now = useNow(60_000);
  const { data, loading, offline, refresh, setData } = useCached<TodayT>("today", () => api.today(), ["today", "paths"]);
  const season = useCached<{ season: Season | null }>("seasonWrap", () => api.season());
  const week = useCached<Week>("week", () => api.week(), ["items", "week"]);
  const unsorted = useCached<{ items: Item[] }>("unsorted", () => api.unsorted(), ["items", "today"]);
  // The New Year journey: a pop-up once a day until done, and a card on top while it is open (15 Dec to 31 Jan).
  const yearJ = useCached<JourneyState | null>("yearJourney", () => (journeyYear(ymd(new Date())) ? yearApi.journey() : Promise.resolve(null)), ["year"]);
  const [events, setEvents] = useState<CalEvent[]>([]);
  // How full today really is: routines, taken time, to-dos and the phone's calendar together.
  const shape = useCached<TodayRhythm>("rhythmToday", async () => {
    const s = new Date(); s.setHours(0, 0, 0, 0);
    const e = new Date(s); e.setDate(e.getDate() + 1);
    return rhythmApi.today(await eventsBetween(s, e).catch(() => []));
  }, ["today", "rhythm"]);
  const [view, setView] = useState<"today" | "tomorrow" | "week">("today");
  // The day on the clock, and whether it fits. Null on an older server or a first start offline: the plain list shows.
  const dayPlan = usePlan(ymd(now), "today");
  const nextPlan = usePlan(addDaysYmd(ymd(now), 1), "tomorrow");
  const changes = usePlanChanges(ymd(now), dayPlan.setData);
  const [leave, setLeave] = useState<string | null>(() => getKv<string>("plan.leave"));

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
  const blocks = (shape.data?.blocks ?? []).filter((b) => !b.assumed).map((b) => ({ ...b, start: clockOn(now, b.time), end: clockOn(now, b.end) }));
  const inBlock = blocks.find((b) => b.start <= now && b.end > now) ?? null;
  // The line up top leaves out working hours; What now? still gets the time to the next event, since work is where tasks happen.
  const nextBlock = blocks.filter((b) => b.start > now).sort((a, b) => a.start.getTime() - b.start.getTime())[0] ?? null;
  const mvd = data.mode?.kind === "mvd";
  const nonNeg = season.data?.season?.non_negotiables ?? [];
  const modeCopy = dayModeCopy(data.dayMode);

  // 1. What slipped: overdue things, things Magnus wasn't sure where to file, and the welcome-back note.
  const slipped = data.overdue ?? [];
  const slippedIds = new Set(slipped.map((i) => i.id));
  const unsure = unsorted.data?.items.length ?? 0;
  const toClose = slipped.length + unsure;
  const closeLine = [
    data.comingBack ? `You were away ${data.daysAway} days, only today counts` : null,
    [slipped.length && data.comingBack ? `${slipped.length} slipped` : null, unsure && (slipped.length || data.comingBack) ? `${unsure} to sort` : null].filter(Boolean).join(" · ") || null,
    toClose ? "One tap each" : null,
  ].filter(Boolean).join(" · ");

  // 2. Now and next: today's events and due things in one list, by time.
  const todayDue = data.due.filter((i) => !slippedIds.has(i.id));
  // A locked goal's step has its own card with its own taps, so it isn't a second row in the list.
  const paths = [...(data.paths ?? [])].sort((a, b) => Number(b.today.isGoalDay && !b.today.did.length) - Number(a.today.isGoalDay && !a.today.did.length));
  const pathItems = new Set(paths.map((p) => p.itemId));
  const plain = todayDue.filter((i) => !pathItems.has(i.id));
  const due = [...(mvd ? plain.slice(0, 3) : plain), ...data.resumed.filter((i) => !slippedIds.has(i.id) && !pathItems.has(i.id))];
  // Once the day is locked in, everything sits at its planned time.
  const plan = dayPlan.data?.locked && !mvd ? dayPlan.data : null;
  const planned = new Map((plan?.rows ?? []).filter((p) => p.itemId && p.key).map((p) => [p.itemId!, p]));
  const noRoom = new Set((plan?.out ?? []).map((o) => o.itemId));
  const asking = !mvd && dayPlan.data && wantsPlan(dayPlan.data) ? dayPlan.data : null;
  const rows: Row_[] = [
    ...todays.filter((e) => e.allDay || e.end > now).map((e): Row_ => ({
      key: `e${e.id}`, at: e.allDay ? null : e.start, event: e, clash: clashes.some(([a, b]) => a.id === e.id || b.id === e.id),
    })),
    // Work and the like: there so the gaps are honest, quiet because there's nothing to do about them.
    ...(shape.data?.blocks ?? []).filter((b) => !b.assumed && clockOn(now, b.end) > now).map((b): Row_ => ({ key: `b${b.id}`, at: clockOn(now, b.time), block: b })),
    ...due.map((i): Row_ => {
      const p = planned.get(i.id);
      return { key: `i${i.id}`, at: p ? clockOn(now, p.from) : noRoom.has(i.id) ? null : itemAt(i), till: p ? clockOn(now, p.to) : undefined, item: i };
    }),
    // A routine with no reminder isn't in the lists, but it is in the plan.
    ...(plan?.rows ?? []).filter((p) => p.kind === "routine" && !due.some((i) => i.id === p.itemId) && !pathItems.has(p.itemId ?? "")).map((p): Row_ => ({ key: `r${p.id}`, at: clockOn(now, p.from), routine: p })),
  ].sort((a, b) => {
    if (!!a.event?.allDay !== !!b.event?.allDay) return a.event?.allDay ? -1 : 1;
    if (!a.at || !b.at) return a.at ? -1 : b.at ? 1 : 0;
    return a.at.getTime() - b.at.getTime();
  });
  const focus = data.focus.filter((g) => !paths.some((p) => p.goal.id === g.id));
  const next = todays.find((e) => !e.allDay && e.start > now);
  const till = nextBlock && (!next || nextBlock.start < next.start) ? nextBlock.start : next?.start ?? null;
  const open = till ? Math.min(free, Math.round((till.getTime() - now.getTime()) / 60_000)) : free;
  // The first timed thing still ahead (or going on) leads the screen; the rest line up under it.
  const lead = asking ? null : rows.find((r) => r.at && !r.block && !r.routine && (r.till ? r.till > now : r.event ? r.event.end > now : r.at.getTime() > now.getTime() - 15 * 60_000)) ?? null;
  // What Focus already shows isn't listed twice, unless it has a time. The block you're in is named in the heading.
  const focusIds = new Set(mvd ? [] : focus.flatMap((g) => data.focusItems.find((i) => i.goal_id === g.id)?.id ?? []));
  const rest = rows.filter((r) => r !== lead && !(r.block && r.block.id === inBlock?.id) && !(r.item && !r.at && focusIds.has(r.item.id)));
  const timed = rest.filter((r) => r.at || r.event);
  const anytime = rest.filter((r) => !r.at && !r.event);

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

  const sunday = now.getDay() === 0;
  async function endMode() {
    if (!data?.mode) return;
    await call({ method: "POST", path: `/v1/modes/${data.mode.id}/end` });
    void refresh();
    void followMode();
  }

  const tomorrowYmd = addDaysYmd(today, 1);
  const tomorrow = busyDays.find((x) => x.d === tomorrowYmd);
  const laterDays = busyDays.filter((x) => x.d !== tomorrowYmd);
  const next1 = nextPlan.data;
  // From the evening on, tomorrow is worth a line of its own.
  const eve = now.getHours() >= 18 && !mvd && next1 && wantsPlan(next1) ? next1 : null;
  const late = plan?.late && leave !== today ? plan : null;
  const yearOpen = yearJ.data?.year && journeyYear(today) && !["done", "skipped"].includes(yearJ.data.review?.status ?? "") ? yearJ.data.year : null;
  const sweepNow = sunday && now.getHours() >= 17;
  const nextMode = data.nextMode && data.nextMode.starts_on <= addDaysYmd(today, 7) ? data.nextMode : null;
  const row = (r: Row_) => r.routine ? <RoutineLine key={r.key} row={r.routine} /> : r.block ? <BlockRow key={r.key} block={r.block} /> : r.event
    ? <EventRow key={r.key} event={r.event} clash={r.clash} />
    : <ItemRow key={r.key} item={r.item!} time={r.at ? hhmm(r.at) : undefined} when={false} onCheck={() => void markDone(r.item!)} />;

  return (
    <Screen inTabs refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void refresh()} />}>
      <Row gap={4} style={{ justifyContent: "space-between", marginTop: 8, marginBottom: 4 }}>
        <View style={{ flex: 1 }}>
          <Muted>
            {now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}
            {data.healthScore != null && modeCopy ? ` · ${modeCopy.label} day` : ""}
            {offline ? " · offline" : ""}
          </Muted>
          <H1>{greeting(now)}</H1>
        </View>
        <IconButton icon="magnifying-glass" label="Ask: search everything" size={24} onPress={() => router.push("/ask")} />
        <ProfileButton />
      </Row>
      <NewYearPrompt state={yearJ.data} />

      {/* 1. Your day comes first: plan it, see if it fits, then follow it. Tomorrow and the week are a tap away. */}
      <Panel tone="time" icon="calendar-dots" title="Your day" right={(
        <Muted style={{ flexShrink: 1, textAlign: "right" }} numberOfLines={1}>
          {clashes.length ? <Text style={{ fontFamily: font.bodySemi, color: t.critical }}>{clashes.length} clash{clashes.length > 1 ? "es" : ""} · </Text> : null}
          {inBlock ? `${inBlock.title} till ${hhmm(inBlock.end)}` : plan ? `${plan.count.done} of ${plan.count.total} done` : asking ? "" : free <= 0 ? "In an event"
            : `${open >= 120 ? `${Math.floor(open / 60)}h` : `${open} min`} free${till ? ` till ${hhmm(till)}` : ""}`}
        </Muted>
      )}>
        <Segments value={view} onChange={setView} options={[
          { key: "today", label: "Today", count: rest.length + (lead ? 1 : 0) },
          { key: "tomorrow", label: "Tomorrow", count: next1 ? next1.count.total - next1.count.done : tomorrow ? tomorrow.evs.length + tomorrow.its.length : 0 },
          { key: "week", label: "Week" },
        ]} />

        {view === "today" ? (
          <>
            {late ? (
              <Verdict over title={late.late!.headline} line={late.late!.line}>
                <Row gap={8} style={{ marginTop: 6 }}>
                  <Button small title="Replan the rest" busy={changes.busy} onPress={() => void changes.change(...(late.cuts.length ? [{ op: "fit" } as const] : []), { op: "lock" })} />
                  <Button small kind="secondary" title="Leave it" style={{ flexGrow: 1 }} onPress={() => { setKv("plan.leave", today); setLeave(today); }} />
                </Row>
              </Verdict>
            ) : plan?.level === "over" ? (
              <Verdict over title={plan.headline} line={plan.line}><Button small title="Open the plan" style={{ alignSelf: "flex-start", marginTop: 6 }} onPress={() => openPlan(today)} /></Verdict>
            ) : null}
            <DidStrip last={changes.last} busy={changes.busy} onUndo={() => void changes.undo()} />
            {asking ? <PlanInvite plan={asking} name="Today" button="Plan today" /> : null}
            {lead ? <Lead row={lead} now={now} onCheck={(i) => void markDone(i)} /> : null}
            {timed.length ? <Few items={timed} max={plan ? 6 : 4}>{row}</Few> : null}
            {anytime.length ? (
              <View>
                {timed.length || lead ? <Row gap={10} style={{ marginBottom: 2 }}><Label>{plan ? "Not in the plan" : "Any time today"}</Label><View style={{ flex: 1 }}><Divider tone="time" /></View></Row> : null}
                <Few items={anytime} max={3}>{row}</Few>
              </View>
            ) : null}
            {!lead && !rest.length ? <Muted>{paths.length ? "Nothing else at a set time." : "Nothing else today."} Say anything into the bar below and it's handled.</Muted> : null}
            {eve ? <NavRow icon="calendar-dots" tone="time" label="Plan tomorrow" line={`${invite(eve).title}. ${eve.headline}.`} onPress={() => openPlan(tomorrowYmd)} /> : null}
          </>
        ) : view === "tomorrow" ? (
          next1 && wantsPlan(next1) ? <PlanInvite plan={next1} name={dayTitle(tomorrowYmd, today)} button="Plan tomorrow" />
            : next1 ? (
              <>
                {next1.locked ? <Muted>{next1.headline}{next1.line ? `. ${next1.line}` : "."}</Muted> : null}
                {next1.rows.length ? (
                  <Pressable onPress={() => openPlan(tomorrowYmd)} accessibilityRole="button" accessibilityLabel="Open tomorrow's plan" style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
                    {next1.rows.map((r, n) => <PlanLine key={r.key ?? `${r.kind}${r.from}${r.title}`} rows={next1.rows} i={n} end={next1.end} />)}
                  </Pressable>
                ) : null}
                <NavRow icon="pencil-simple" tone="time" label={next1.locked ? "Change the plan" : "Put something on it"} onPress={() => openPlan(tomorrowYmd)} />
              </>
            ) : tomorrow ? <DayList x={tomorrow} /> : <Muted>Nothing on tomorrow yet.</Muted>
        ) : (
          <>
            {nextMode ? <NavRow icon={MODE_ICON[nextMode.kind]} tone="time" label={modeTitle(nextMode, today)} line="Starts on its own. Tap to change it." onPress={() => router.push("/modes")} /> : null}
            {laterDays.length ? (
              <Few items={laterDays} max={3}>{(x) => (
                <View key={x.d} style={{ paddingBottom: 6 }}>
                  <Label color={t.tone.time.fg}>{dayName(x.d)}</Label>
                  <DayList x={x} />
                </View>
              )}</Few>
            ) : <Muted>Nothing on the days after tomorrow yet.</Muted>}
            {waiting.length ? <View><Label>Waiting on</Label><Few items={waiting} max={3}>{(i) => <ItemRow key={i.id} item={i} />}</Few></View> : null}
            <NavRow icon="calendar-dots" tone="time" label="See the whole week" line="What keeps slipping and where your time went." onPress={() => router.navigate("/week")} />
          </>
        )}

        {plan && view === "today" ? <NavRow icon="pencil-simple" tone="time" label="Change today's plan" line={late || plan.level === "over" ? null : `${plan.headline}.`} onPress={() => openPlan(today)} /> : null}
        <Row gap={6}>
          <Button small kind="secondary" icon="compass" title="What now?" style={{ flexGrow: 1, minHeight: 46, paddingHorizontal: 8 }} onPress={() => router.push({ pathname: "/what-now", params: { free: String(free) } })} />
          <Button small kind="secondary" icon="timer" title="Pomodoro" style={{ flexGrow: 1, minHeight: 46, paddingHorizontal: 8 }} onPress={() => router.push("/focus")} />
          {stopsToday ? <Button small kind="secondary" icon="path" title="Route" style={{ flexGrow: 1, minHeight: 46, paddingHorizontal: 8 }} onPress={() => router.push("/route")} /> : null}
        </Row>
      </Panel>

      {/* In the evening, the day's close. */}
      <CloseDayCard now={now} />

      {data.mode ? (
        <Notice icon={MODE_ICON[data.mode.kind]} title={modeTitle(data.mode, today)} onPress={() => router.push("/modes")}
          line={`${modeLine(data.mode.kind, data.waiting ?? 0)}${mvd && data.mvdStreak > 1 ? ` Day ${data.mvdStreak} of 28.` : ""}`}
          right={<Button small kind="secondary" title="End" onPress={() => void endMode()} />} />
      ) : null}

      {/* 2. Everything that wants an answer, in one place, and gone when there is nothing. */}
      {toClose || data.comingBack || yearOpen || sweepNow ? (
        <Panel tone={toClose || data.comingBack ? "alert" : "plain"} icon="bell" title={toClose || data.comingBack ? "Needs you" : "When you have a minute"} style={{ gap: 4 }}>
          {toClose || data.comingBack ? (
            <NavRow icon="tray" tone="alert" onPress={() => router.push("/catch-up")} line={closeLine}
              label={data.comingBack ? "Welcome back" : slipped.length ? `${slipped.length === 1 ? "1 thing" : `${slipped.length} things`} slipped` : `${unsure} to sort`} />
          ) : null}
          {sweepNow ? <NavRow icon="broom" label="Sunday sweep" line="Five minutes to clear the week." onPress={() => router.push("/sweep")} /> : null}
          {yearOpen ? <NavRow icon="confetti" label={`Close out ${yearOpen - 1}, set up ${yearOpen}`} line="About 8 minutes." onPress={() => router.push("/new-year")} /> : null}
        </Panel>
      ) : null}

      {/* The steps they locked in. */}
      {paths.map((p) => <PathCard key={p.goal.id} path={p} today={today} onChange={(x) => setData({ ...data, paths: data.paths!.map((o) => (o.goal.id === x.goal.id ? x : o)) })} />)}

      {/* 3. Focus (non-negotiables on a minimum viable day), with today's card from the Board. */}
      {mvd && nonNeg.length ? (
        <Panel icon="target" title="Non-negotiables">
          {nonNeg.map((n, i) => <Row key={i} gap={12} style={{ minHeight: 34 }}><PillarMark pillar={n.pillar ?? null} size={22} /><Body style={{ flex: 1 }}>{n.title}</Body></Row>)}
        </Panel>
      ) : data.focus.length ? (
        <Panel icon="target" title="Focus" right="Goals" onPress={() => router.push("/goals")}>
          <View>
            {[...focus].sort((a, b) => PILLARS.indexOf(a.pillar) - PILLARS.indexOf(b.pillar)).map((g) => {
              const item = data.focusItems.find((i) => i.goal_id === g.id);
              const did = !item && cachedItems().some((i) => i.goal_id === g.id && (doneForToday(i, now) || (i.status === "done" && !!i.completed_at && ymd(new Date(i.completed_at)) === today)));
              return <FocusRow key={g.id} goal={g} item={item} did={did} onCheck={item ? () => void markDone(item) : undefined} />;
            })}
          </View>
          {!mvd ? <BoardTodayCard /> : null}
        </Panel>
      ) : !data.setupDone ? (
        <Notice icon="target" title="Set your season" line="Seven quick steps: north star, pillar order, one focus each. Makes What now? much smarter." onPress={() => router.push("/goals")} />
      ) : null}

      {/* 4. The journal. */}
      <JournalToday now={now} />

      {/* 5. Ways out. They live under You, Lists and the Journal too, so here they are only words and an icon. */}
      <Row gap={8} style={{ flexWrap: "wrap", justifyContent: "center", paddingVertical: 4 }}>
        <Chip icon="brain" label="On my mind" onPress={() => router.push("/mind")} />
        <Chip icon="calendar-dots" label="Week" onPress={() => router.navigate("/week")} />
        <Chip icon="repeat" label="Routines" onPress={() => router.push("/routines")} />
        <Chip icon={data.mode ? MODE_ICON[data.mode.kind] : "suitcase-rolling"} label="Modes" onPress={() => router.push("/modes")} />
        <Chip icon="moon-stars" label="Close the day" onPress={() => router.push("/close-day")} />
        {sunday && !sweepNow ? <Chip icon="broom" label="Sunday sweep" onPress={() => router.push("/sweep")} /> : null}
      </Row>
      {offline ? <Pressable onPress={() => Alert.alert("Offline", "Showing your last saved day. Captures are kept and sent when you're back online.")}><Muted>Showing saved copy</Muted></Pressable> : null}
    </Screen>
  );
}

/** A day's events and things in the order they happen: all-day first, then by the clock, then whatever has no time. */
function DayList({ x }: { x: { evs: CalEvent[]; its: Item[] } }) {
  return (
    <>
      {[
        ...x.evs.map((e) => ({ at: e.allDay ? "" : hhmm(e.start), row: <EventRow key={e.id} event={e} /> })),
        ...x.its.map((i) => {
          const time = itemAt(i) ? hhmm(itemAt(i)!) : "";
          return { at: time || "99", row: <ItemRow key={i.id} item={i} time={time} onCheck={() => void markDone(i)} /> };
        }),
      ].sort((a, b) => a.at.localeCompare(b.at)).map((r) => r.row)}
    </>
  );
}

/** A planned routine with no reminder of its own, ticked from here. */
function RoutineLine({ row }: { row: PlanRow }) {
  const t = useTheme();
  return (
    <Row gap={12} style={{ minHeight: 52, paddingVertical: 7 }}>
      <Mono style={{ width: TIME_COLUMN }}>{row.from}</Mono>
      <View style={{ width: 34, alignItems: "center" }}>
        <Pressable onPress={() => void rhythmApi.log(row.id!, "done").catch((e) => Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e)))} hitSlop={12} accessibilityRole="checkbox" accessibilityState={{ checked: false }} accessibilityLabel={`Mark ${row.title} done`}
          style={({ pressed }) => ({ width: 26, height: 26, borderRadius: 13, borderWidth: 2.5, borderColor: row.pillar ? t.pillar[row.pillar] : t.muted, backgroundColor: pressed ? t.muted : "transparent" })} />
      </View>
      <Body style={{ flex: 1 }} numberOfLines={2}>{row.title}</Body>
    </Row>
  );
}

/** "in 40 min", "in 2h 10m", "now". */
function until(at: Date, now: Date): string {
  const m = Math.round((at.getTime() - now.getTime()) / 60_000);
  if (m <= 0) return "Now";
  return m < 60 ? `In ${m} min` : `In ${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

/**
 * The next thing, printed large. A thing of yours takes its pillar's dye; anything without one takes the
 * day's own. It is the only block this size on the screen, so it is what you see first.
 */
function Lead({ row, now, onCheck }: { row: Row_; now: Date; onCheck: (i: Item) => void }) {
  const t = useTheme();
  const { event, item } = row;
  const pillar = item?.pillar ?? null;
  const { dye: bg, onDye: fg } = t.tone[pillar ?? "time"];
  const icon = item ? itemIcon(item) : "calendar-dots";
  const line = event
    ? [`${hhmm(event.start)} to ${hhmm(event.end)}`, event.location].filter(Boolean).join(" · ")
    : [hhmm(row.at!), itemSubtitle(item!, now, { when: false })].filter(Boolean).join(" · ");
  return (
    <Pressable onPress={item ? () => router.push(`/item/${item.id}`) : undefined} accessibilityRole={item ? "button" : undefined}
      style={({ pressed }) => ({ backgroundColor: bg, borderRadius: 18, padding: 16, paddingBottom: 14, overflow: "hidden", opacity: pressed && item ? 0.88 : 1 })}>
      {/* The same icon again, oversized and faint: the block's own pattern. The words keep clear of it. */}
      <View pointerEvents="none" style={{ position: "absolute", right: -22, bottom: -30, opacity: 0.07 }}><Icon name={icon} size={132} color={fg} /></View>
      <Row gap={8}>
        <Icon name={icon} size={20} color={fg} />
        <Text style={{ flex: 1, fontFamily: font.bodySemi, fontSize: 15, color: fg, ...tabular }}>{row.till && row.at! <= now ? `Now, till ${hhmm(row.till)}` : until(row.at!, now)}</Text>
        {item ? <Check item={item} onCheck={() => onCheck(item)} size={32} color={fg} /> : null}
      </Row>
      <Text numberOfLines={3} style={{ fontFamily: font.headingBold, fontSize: 22, lineHeight: 28, letterSpacing: -0.3, color: fg, marginTop: 8, marginRight: 64 }}>{event ? event.title : item!.title}</Text>
      <Text numberOfLines={2} style={{ fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 21, color: fg, marginTop: 4, marginRight: 84, ...tabular }}>{line}</Text>
      {row.clash ? <Row gap={6} style={{ marginTop: 6 }}><Icon name="warning-circle" size={16} color={fg} /><Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: fg }}>Overlaps another event</Text></Row> : null}
    </Pressable>
  );
}

function EventRow({ event, clash }: { event: CalEvent; clash?: boolean }) {
  const t = useTheme();
  return (
    <Row gap={12} style={{ minHeight: 52, paddingVertical: 7 }}>
      <Mono style={{ width: TIME_COLUMN }}>{event.allDay ? "All day" : hhmm(event.start)}</Mono>
      <View style={{ width: 34, alignItems: "center" }}><Icon name={clash ? "warning-circle" : "calendar-dots"} size={24} color={clash ? t.critical : t.muted} /></View>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={2} style={{ fontFamily: font.bodyMedium, fontSize: 16, lineHeight: 22, color: t.ink }}>{event.title}</Text>
        {event.location || clash ? <Muted numberOfLines={1}>{[clash ? "Overlaps another event" : null, event.location].filter(Boolean).join(" · ")}</Muted> : null}
      </View>
    </Row>
  );
}

function BlockRow({ block }: { block: TodayRhythm["blocks"][number] }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => router.push("/routines")} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44, opacity: pressed ? 0.6 : 1 })}>
      <Mono style={{ width: TIME_COLUMN }}>{block.time}</Mono>
      <View style={{ width: 34, alignItems: "center" }}><Icon name="briefcase" size={22} color={t.muted} /></View>
      <Muted style={{ flex: 1 }}>{block.title} till {block.end}</Muted>
    </Pressable>
  );
}

/** One pillar's focus this season: its stamp on its own dye, the next step you can finish from here, and the goal it is for. */
function FocusRow({ goal, item, did, onCheck }: { goal: Goal; item?: Item; did?: boolean; onCheck?: () => void }) {
  const t = useTheme();
  const none = did ? "Done for today" : "No next step yet";
  return (
    <Pressable onPress={() => router.push(item ? `/item/${item.id}` : "/goals")} accessibilityRole="button"
      accessibilityLabel={`${PILLAR_LABEL[goal.pillar]}: ${goal.title}. ${item ? `Next: ${item.title}` : none}`}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 58, paddingVertical: 7, opacity: pressed ? 0.6 : 1 })}>
      <Tile name={goal.pillar} pillar={goal.pillar} kind="solid" size={42} />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={2} style={{ fontFamily: font.bodySemi, fontSize: 16, lineHeight: 22, color: t.ink }}>{item?.title ?? goal.title}</Text>
        <Muted numberOfLines={1}>{item ? goal.title : none}</Muted>
      </View>
      {item && onCheck ? <Check item={item} onCheck={onCheck} /> : did ? <Icon name="check-circle" size={26} color={t.pillar[goal.pillar]} /> : null}
    </Pressable>
  );
}
