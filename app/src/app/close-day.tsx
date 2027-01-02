import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useRef, useState } from "react";
import { Alert, BackHandler, Text, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CompleteJournal, useJournalDraft } from "../components/CompleteJournal";
import { EveningNudgeCard } from "../components/EveningNudge";
import { CountedCard } from "../components/Counted";
import { Icon, MagnusMark, Tile } from "../components/Icon";
import { JournalCandidates } from "../components/JournalCandidates";
import { LooseEnds } from "../components/LooseEnds";
import { OffYourMind } from "../components/OffYourMind";
import { CountUp, StampProgress } from "../components/NewYearBits";
import { CategoryIcon } from "../components/SpendBits";
import { Body, Button, Card, H1, H2, H3, IconButton, Label, Mono, Muted, PillarMark, Row, Screen } from "../components/ui";
import { eventsBetween } from "../lib/calendar";
import { closeDay, closedDay, dayApi, emptyHead, keepDayPhotos, keepMoment, NO_MOMENT, unsent, type CloseDraft, type Closing, type DayFacts, type DayReview } from "../lib/day";
import { closingDay, reviewLine } from "../lib/evening";
import { useCached } from "../lib/hooks";
import { moodIcon, type Recall } from "../lib/journal";
import { addDaysYmd, hhmm, ymd } from "../lib/logic";
import { CATEGORY_META, clock, rupees } from "../lib/spends";
import { font, Night, tabular, useTheme } from "../lib/theme";

type Step = "look" | "loose" | "words" | "review";
const ORDER: Step[] = ["look", "loose", "words", "review"];

/**
 * Closing the day, in the order an evening goes: look back at what you did (to-dos, focus, the health app,
 * money), put down what's still open, write today's journal (the same one as on the Journal tab), then hear the day
 * back from Magnus. Always on the dark
 * cloth, since it's the last thing before sleep. Every step can be skipped, and a half-finished one is
 * kept on the phone.
 */
export default function CloseDayScreen() {
  return <Night.Provider value><StatusBar style="light" /><CloseDay /></Night.Provider>;
}

function CloseDay() {
  const [day] = useState(() => closingDay(new Date()));
  const { data, offline, error, refresh } = useCached<DayReview>("dayReview", () => dayApi.review(day), ["items", "spends", "journal"]);
  const review = data?.facts.day === day ? data : null;
  const { draft, change, reload } = useJournalDraft(() => day);
  /** Closed on this phone already: go straight to what was said, unless words are half written. */
  const [waiting, setWaiting] = useState(() => closedDay() === day && !unsent(draft));
  const [step, setStep] = useState<Step>(waiting ? "review" : "look");
  const [closed, setClosed] = useState<Closing | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [calendar, setCalendar] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  /** The brain dump's message in Chat, to show where it went. */
  const [dumpId, setDumpId] = useState<string | null>(null);
  const moved = useRef(false);

  useEffect(() => {
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    // Only what you were at: all-day entries are mostly birthdays and holidays.
    void eventsBetween(new Date(y, m - 1, d), new Date(y, m - 1, d + 1))
      .then((es) => setCalendar(es.filter((e) => !e.allDay).map((e) => e.title))).catch(() => {});
  }, [day]);

  // Closed on another phone, or read since: show what Magnus said, unless you've already moved on from here.
  useEffect(() => {
    if (moved.current || !review?.closed || unsent(draft)) return;
    setClosed(review.closed);
    setWaiting(false);
    setStep("review");
  }, [review]);

  const steps = ORDER.filter((s) => s !== "loose" || left !== 0 || step === "loose");
  const at = steps.indexOf(step);
  const go = (s: Step) => { moved.current = true; void Haptics.selectionAsync(); setStep(s); };
  // Opened from the nudge there is nothing behind this screen.
  const leave = () => { if (router.canGoBack()) router.back(); else router.replace("/today"); };
  const back = () => {
    if (at <= 0 || step === "review") leave();
    else go(steps[at - 1]!);
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => sub.remove();
  });

  async function close(all: CloseDraft) {
    setBusy(true);
    // Out of the draft first, so trying again after a failed close never keeps the moment twice.
    const rest = { ...all, ...NO_MOMENT, dayPhotos: [] };
    change(rest);
    try {
      keepDayPhotos(all);
      await keepMoment(all);
      const done = await closeDay(rest, calendar);
      moved.current = true;
      setDumpId(await emptyHead(rest));
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setClosed(done);
      setWaiting(!done);
      setStep("review");
    } catch (e) {
      Alert.alert("Couldn't close the day", `${e instanceof Error ? e.message : String(e)}\n\nYour words are still here.`);
    } finally { setBusy(false); }
  }

  const header = (
    <Row gap={8} style={{ paddingHorizontal: 8, height: 52 }}>
      <IconButton icon={at <= 0 || step === "review" ? "x" : "arrow-left"} label={at <= 0 || step === "review" ? "Leave" : "Back"} size={24} onPress={back} />
      <View style={{ flex: 1, paddingHorizontal: 24, height: 24 }}><StampProgress count={steps.length} at={Math.max(0, at)} /></View>
      <View style={{ width: 44 }} />
    </Row>
  );

  return (
    <Screen key={step} header={header} footer={
      step === "look" ? <Foot><Button title="Next" onPress={() => go(left === 0 ? "words" : "loose")} /></Foot>
      : step === "loose" ? <Foot><Button title={left ? "Leave the rest" : "Next"} onPress={() => go("words")} /></Foot>
      : step === "review" ? <Foot><Button title="Good night" icon="moon-stars" onPress={leave} /></Foot> : null}>
      {step === "look" ? <LookBack facts={review?.facts ?? null} calendar={calendar} offline={offline} error={error} onRetry={() => void refresh()} /> : null}
      {/* Kept mounted out of sight on the first step, so an empty one can be skipped. */}
      <View style={step === "loose" ? { gap: 12 } : { display: "none" }}>
        <H1>What's still open</H1>
        <Muted>One tap each, and tomorrow has it instead of your head.</Muted>
        {step === "look" || step === "loose" ? <LooseEnds day={day} evening onLeft={setLeft} /> : null}
        {left === 0 ? <Card><Body>That's everything. Nothing is waiting on you tonight.</Body></Card> : null}
      </View>
      {step === "words" ? <HowWasIt draft={draft} change={change} ask={review?.ask ?? "What was today about?"} entries={review?.facts.entries ?? []} busy={busy} onClose={(d) => void close(d)} /> : null}
      {step === "review" ? (
        <ReviewStep closed={waiting ? null : closed} dumpId={dumpId} tomorrow={review?.facts.tomorrow ?? []} onMore={() => { reload(); go("words"); }} />
      ) : null}
    </Screen>
  );
}

function Foot({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 + insets.bottom }}>{children}</View>;
}

const Rise = ({ i, children }: { i: number; children: React.ReactNode }) => <Animated.View entering={FadeInDown.delay(i * 90).duration(320)}>{children}</Animated.View>;
const hm = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);

/** Step 1: the day, from what LifeOS already knows. Only what happened, never what didn't. */
function LookBack({ facts: f, calendar, offline, error, onRetry }: { facts: DayFacts | null; calendar: string[]; offline: boolean; error: string | null; onRetry: () => void }) {
  const t = useTheme();
  const [all, setAll] = useState(false);
  if (!f) {
    return (
      <>
        <H1>Today, looking back</H1>
        {offline || error ? (
          <Card>
            <Body>{offline ? "No connection, so the look back has to wait. You can still say how today was." : "Couldn't load today's look back. You can still say how today was."}</Body>
            <Button small kind="secondary" title="Try again" onPress={onRetry} />
          </Card>
        ) : <Muted>Gathering your day…</Muted>}
      </>
    );
  }
  const h = f.health, m = f.money;
  const events = [...new Set([...f.events, ...calendar])];
  const shown = all ? f.done : f.done.slice(0, 6);
  const line = reviewLine(f.done.length);
  return (
    <>
      <View>
        <Muted>{new Date(`${f.day}T12:00:00`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" })}</Muted>
        <H1>Today, looking back</H1>
      </View>

      <Rise i={0}>
        <Card style={{ gap: 10 }}>
          {f.done.length ? (
            <>
              <Row gap={12}>
                <CountUp to={f.done.length} />
                <Body style={{ flex: 1 }}>{line}</Body>
              </Row>
              {/* One stamp for each thing you finished, in its pillar's colour. */}
              <Row gap={8} style={{ flexWrap: "wrap" }}>{f.done.slice(0, 30).map((d) => <PillarMark key={d.id} pillar={d.pillar} size={24} />)}</Row>
              <View>
                {shown.map((d) => (
                  <Row key={d.id} gap={10} style={{ minHeight: 32 }}><Icon name="check" size={16} color={t.muted} /><Body style={{ flex: 1 }} numberOfLines={1}>{d.title}</Body></Row>
                ))}
              </View>
              {f.done.length > shown.length ? <Button small kind="ghost" title={`${f.done.length - shown.length} more`} onPress={() => setAll(true)} /> : null}
            </>
          ) : <Body>{line}</Body>}
        </Card>
      </Rise>

      {f.focus.minutes || events.length || f.moments.length ? (
        <Rise i={1}>
          <Card style={{ gap: 12 }}>
            {f.focus.minutes ? <Fact icon="timer" title={`${hm(f.focus.minutes)} of focus`} line={f.focus.rounds ? `${f.focus.rounds} Pomodoro round${f.focus.rounds > 1 ? "s" : ""}` : null} /> : null}
            {events.length ? <Fact icon="calendar-dots" title={events.slice(0, 3).join(", ")} line={events.length > 3 ? `and ${events.length - 3} more` : "On your calendar"} /> : null}
            {f.moments.length ? <Fact icon="flower" title={f.moments[0]!} line={f.moments.length > 1 ? `and ${f.moments.length - 1} more moment${f.moments.length > 2 ? "s" : ""}` : "A moment you kept"} /> : null}
          </Card>
        </Rise>
      ) : null}

      {h ? (
        <Rise i={2}>
          <Card style={{ gap: 12 }}>
            <Row gap={14}>
              <Tile name="health" pillar="health" size={44} />
              <View style={{ flex: 1 }}>
                <H3>{h.trained.length ? h.trained.join(" · ") : h.steps ? "You were on your feet" : "From Magnus Health"}</H3>
                <Muted>{h.asOf ? `Magnus Health, as of ${clock(h.asOf)}` : "Magnus Health"}</Muted>
              </View>
            </Row>
            <Row gap={8} style={{ alignItems: "flex-start" }}>
              {[
                h.score != null ? [String(h.score), "health score"] : null,
                h.steps ? [h.steps.toLocaleString("en-IN"), h.stepsTarget ? `of ${h.stepsTarget.toLocaleString("en-IN")} steps` : "steps"] : null,
                h.sleepMinutes ? [hm(h.sleepMinutes), "slept"] : null,
                h.calories && h.flag !== "unlogged" ? [h.calories.toLocaleString("en-IN"), h.proteinG ? `kcal, ${h.proteinG} g protein` : "kcal"] : null,
              ].filter((x): x is string[] => !!x).slice(0, 3).map(([n, l]) => <Figure key={l} n={n!} label={l!} />)}
            </Row>
            {h.flag === "paused" ? <Muted>Your health plan is paused today.</Muted> : null}
          </Card>
        </Rise>
      ) : null}

      {m ? (
        <Rise i={3}>
          <Card style={{ gap: 12 }}>
            <Row gap={14}>
              <Tile name="wallet" pillar="wealth" size={44} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: font.headingBold, fontSize: 24, lineHeight: 32, color: t.ink, ...tabular }}>{m.spent ? `${rupees(m.spent)} spent` : "Nothing spent"}</Text>
                <Muted>{m.usualDay ? `A usual day is about ${rupees(m.usualDay)}` : m.spent ? "From your spends" : "Nothing in your spends for today"}</Muted>
              </View>
            </Row>
            {m.top.map((s) => (
              <Row key={s.id} gap={12} style={{ minHeight: 30 }}>
                <CategoryIcon category={s.category} />
                <Body style={{ flex: 1 }} numberOfLines={1}>{s.merchant ?? CATEGORY_META[s.category].label}</Body>
                <Mono color={t.ink}>{rupees(s.amount)}</Mono>
              </Row>
            ))}
            {m.count > m.top.length ? <Muted>and {m.count - m.top.length} smaller</Muted> : null}
            {m.needsLook ? <Button small kind="secondary" title={`${m.needsLook} to sort in Money`} onPress={() => router.push("/spends")} /> : null}
          </Card>
        </Rise>
      ) : null}
    </>
  );
}

function Fact({ icon, title, line }: { icon: React.ComponentProps<typeof Icon>["name"]; title: string; line?: string | null }) {
  return <Row gap={14}><Tile name={icon} size={38} /><View style={{ flex: 1 }}><Body numberOfLines={2}>{title}</Body>{line ? <Muted>{line}</Muted> : null}</View></Row>;
}

function Figure({ n, label }: { n: string; label: string }) {
  const t = useTheme();
  return <View style={{ flex: 1 }}><Text style={{ fontFamily: font.headingBold, fontSize: 22, lineHeight: 30, color: t.ink, ...tabular }}>{n}</Text><Muted>{label}</Muted></View>;
}

/** Step 3: today's whole journal, the same one as on the Journal tab, plus energy. All optional. */
function HowWasIt({ draft, change, ask, entries, busy, onClose }: {
  draft: CloseDraft; change: (p: Partial<CloseDraft>) => void; ask: string; entries: DayFacts["entries"]; busy: boolean; onClose: (d: CloseDraft) => void;
}) {
  return (
    <>
      <H1>How was it?</H1>
      <CompleteJournal draft={draft} change={change} ask={ask} energy said={entries} foot={({ empty, settle }) => (
        <View style={{ gap: 8, marginTop: 4 }}>
          <Button title={empty ? "Close without writing" : "Close the day"} kind={empty ? "secondary" : "primary"} busy={busy} onPress={() => void settle().then(onClose)} />
          {busy ? <Muted style={{ textAlign: "center" }}>Magnus is reading your day…</Muted> : null}
        </View>
      )} />
      <JournalCandidates />
    </>
  );
}

/** Step 4: the day, heard back. Then what tomorrow opens with, and when to be nudged. */
function ReviewStep({ closed, dumpId, tomorrow, onMore }: { closed: Closing | null; dumpId: string | null; tomorrow: DayFacts["tomorrow"]; onMore: () => void }) {
  const t = useTheme();
  return (
    <>
      <Row gap={12} style={{ marginTop: 8 }}>
        <Icon name="moon-stars" size={34} color={t.ink} />
        <H1 style={{ flex: 1 }}>The day is closed</H1>
      </Row>
      <Card style={{ gap: 12, padding: 20 }}>
        <Row gap={10}>
          <MagnusMark size={22} dyed />
          <Label color={t.ink} style={{ flex: 1 }}>Magnus on your day</Label>
          {closed?.mood != null ? <Icon name={moodIcon(closed.mood)} size={22} /> : null}
        </Row>
        <Text style={{ fontFamily: font.body, fontSize: 18, lineHeight: 28, color: t.ink }}>
          {closed?.review ?? "Saved on your phone. Magnus will read it as soon as you're back online, and the answer will be in your Journal."}
        </Text>
        {closed?.by === "code" ? <Muted>Magnus couldn't read it just now, so this is the day in numbers. Your words are saved.</Muted> : null}
      </Card>
      {closed?.entryId && closed.counted?.length ? <Card><CountedCard entryId={closed.entryId} counted={closed.counted} /></Card> : null}
      {dumpId ? <><OffYourMind clientId={dumpId} /><JournalCandidates /></> : null}
      {closed?.recall ? <RecallCard r={closed.recall} /> : null}
      {closed ? (
        <Card>
          <H2>{tomorrow.length ? "Tomorrow starts with" : "Tomorrow is open"}</H2>
          {tomorrow.map((i) => <Row key={`${i.at}${i.title}`} gap={12} style={{ minHeight: 30 }}><Mono style={{ width: 52 }}>{i.at ? hhmm(new Date(i.at)) : ""}</Mono><Body style={{ flex: 1 }} numberOfLines={1}>{i.title}</Body></Row>)}
          <Button small kind="secondary" icon="calendar-dots" title="Plan tomorrow" style={{ alignSelf: "flex-start" }} onPress={() => router.replace({ pathname: "/plan", params: { day: addDaysYmd(ymd(new Date(Date.now() - 4 * 3_600_000)), 1) } })} />
        </Card>
      ) : null}
      <EveningNudgeCard />
      <Button small kind="ghost" title="Add something more" onPress={onMore} style={{ alignSelf: "center" }} />
    </>
  );
}

function RecallCard({ r }: { r: Recall }) {
  return (
    <Card>
      <Label>This will pass</Label>
      <Body>{r.text}</Body>
      {r.quote ? <Muted>Then you wrote: “{r.quote}”</Muted> : null}
    </Card>
  );
}
