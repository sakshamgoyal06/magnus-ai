import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import React, { useEffect, useRef, useState } from "react";
import { Alert, BackHandler, Pressable, Text, TextInput, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { openPictures } from "../components/BoardBits";
import { EveningNudgeCard } from "../components/EveningNudge";
import { Icon, MagnusMark, Tile } from "../components/Icon";
import { MAX_PHOTOS, PhotoPicker } from "../components/ItemPhotos";
import { JournalCandidates } from "../components/JournalCandidates";
import { LooseEnds } from "../components/LooseEnds";
import { OffYourMind } from "../components/OffYourMind";
import { CountUp, StampProgress } from "../components/NewYearBits";
import { CategoryIcon } from "../components/SpendBits";
import { Body, Button, Card, Field, H1, H2, H3, IconButton, Label, Mono, Muted, PillarMark, Row, Screen } from "../components/ui";
import { eventsBetween } from "../lib/calendar";
import { closeDay, closeDraft, closedDay, dayApi, emptyHead, keepPhotos, saveDraft, unsent, type CloseDraft, type Closing, type DayFacts, type DayReview } from "../lib/day";
import { useDictation } from "../lib/dictation";
import { closingDay, reviewLine } from "../lib/evening";
import { useCached } from "../lib/hooks";
import { ENERGY_LABELS, moodIcon, moodLabel, MOOD_LABELS, type Recall } from "../lib/journal";
import { hhmm } from "../lib/logic";
import { CATEGORY_META, clock, rupees } from "../lib/spends";
import { font, Night, tabular, useTheme } from "../lib/theme";

type Words = Pick<CloseDraft, "text" | "spoken" | "dump" | "dumpSpoken">;
type Step = "look" | "loose" | "words" | "review";
const ORDER: Step[] = ["look", "loose", "words", "review"];
const LEVELS = [-2, -1, 0, 1, 2];

/**
 * Closing the day, in the order an evening goes: look back at what you did (to-dos, focus, the health app,
 * money), put down what's still open, write today's journal entry and empty your head, then hear the day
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
  const [draft, setDraft] = useState<CloseDraft>(() => closeDraft(day));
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

  const change = (p: Partial<CloseDraft>) => setDraft((d) => { const n = { ...d, ...p }; saveDraft(n); return n; });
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

  async function close(words: Words) {
    setBusy(true);
    try {
      const { photos, caption } = draft;
      if (photos.length) {
        // Out of the draft first, so trying again after a failed close never keeps them twice.
        change({ photos: [], caption: "" });
        await keepPhotos({ photos, caption });
      }
      const done = await closeDay({ ...draft, ...words }, calendar);
      moved.current = true;
      setDumpId(await emptyHead(words));
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setClosed(done);
      setWaiting(!done);
      setStep("review");
    } catch (e) {
      change(words);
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
      {step === "words" ? <HowWasIt draft={draft} change={change} ask={review?.ask ?? "What was today about?"} entries={review?.facts.entries ?? []} busy={busy} onClose={(w) => void close(w)} /> : null}
      {step === "review" ? (
        <ReviewStep closed={waiting ? null : closed} dumpId={dumpId} tomorrow={review?.facts.tomorrow ?? []} onMore={() => { setDraft(closeDraft(day)); go("words"); }} />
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

/** Step 3: mood, energy, today's journal entry, photos, and whatever else is in your head. Typed or spoken, all optional. */
function HowWasIt({ draft: d, change, ask, entries, busy, onClose }: {
  draft: CloseDraft; change: (p: Partial<CloseDraft>) => void; ask: string; entries: DayFacts["entries"]; busy: boolean;
  onClose: (words: Words) => void;
}) {
  const t = useTheme();
  const dict = useDictation();
  // One microphone, so one box listens at a time.
  const [into, setInto] = useState<"text" | "dump">("text");
  const words = (heard: string): Words => ({
    text: d.text, spoken: d.spoken, dump: d.dump, dumpSpoken: d.dumpSpoken,
    ...(!heard ? {} : into === "text" ? { text: joined(d.text, heard), spoken: true } : { dump: joined(d.dump, heard), dumpSpoken: true }),
  });

  async function mic(box: "text" | "dump") {
    if (dict.listening) { change(words(await dict.stop())); if (into === box) return; }
    setInto(box);
    if (await dict.start()) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  }
  async function finish() { onClose(words(dict.listening ? await dict.stop() : "")); }
  const said = entries.filter((e) => e.summary);
  async function addPhotos(from: "camera" | "gallery") {
    if (dict.listening) change(words(await dict.stop()));
    const uris = await openPictures(from, MAX_PHOTOS - d.photos.length);
    if (uris.length) change({ photos: [...d.photos, ...uris].slice(0, MAX_PHOTOS) });
  }
  const nothing = !unsent(d) && d.mood == null && !dict.listening;

  return (
    <>
      <H1>How was it?</H1>
      <Row gap={6}>
        {LEVELS.map((m) => {
          const on = d.mood === m;
          return (
            <Pressable key={m} onPress={() => { void Haptics.selectionAsync(); change({ mood: on ? null : m }); }} accessibilityRole="button" accessibilityLabel={`Mood ${moodLabel(m)}`} accessibilityState={{ selected: on }}
              style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 4, paddingVertical: 14, borderRadius: 16, backgroundColor: on ? t.action : t.surface, opacity: pressed ? 0.8 : 1 })}>
              <Icon name={moodIcon(m)} size={30} color={on ? t.actionInk : t.ink} />
              <Text style={{ fontFamily: font.bodyMedium, fontSize: 13, color: on ? t.actionInk : t.muted }}>{MOOD_LABELS[m + 2]}</Text>
            </Pressable>
          );
        })}
      </Row>
      <Label>Energy</Label>
      <Row gap={6}>
        {LEVELS.map((e) => {
          const on = d.energy === e;
          return (
            <Pressable key={e} onPress={() => { void Haptics.selectionAsync(); change({ energy: on ? null : e }); }} accessibilityRole="button" accessibilityLabel={`Energy ${ENERGY_LABELS[e + 2]}`} accessibilityState={{ selected: on }}
              style={({ pressed }) => ({ flex: 1, alignItems: "center", justifyContent: "center", minHeight: 44, borderRadius: 14, backgroundColor: on ? t.action : t.surface, opacity: pressed ? 0.8 : 1 })}>
              <Text numberOfLines={1} style={{ fontFamily: font.bodyMedium, fontSize: 14, color: on ? t.actionInk : t.ink }}>{ENERGY_LABELS[e + 2]}</Text>
            </Pressable>
          );
        })}
      </Row>

      <WordsCard title="Today's journal" line={ask} hint="Aaj kaisa raha…" label="Today's journal entry" value={d.text} live={dict.listening && into === "text" ? dict.live : null}
        onChange={(text) => change({ text })} onMic={() => void mic("text")} icon="notebook" />
      {said.length ? (
        <Card>
          <Label>Already in today's journal</Label>
          {said.map((e) => <Row key={e.id} gap={10} style={{ alignItems: "flex-start" }}><Icon name={e.mood != null ? moodIcon(e.mood) : "notebook"} size={16} color={t.muted} style={{ marginTop: 4 }} /><Body style={{ flex: 1 }} numberOfLines={2}>{e.summary}</Body></Row>)}
        </Card>
      ) : null}
      <JournalCandidates />

      <Card style={{ gap: 12, marginTop: 4 }}>
        <Row gap={12} style={{ alignItems: "flex-start" }}>
          <Icon name="images" size={22} style={{ marginTop: 1 }} />
          <View style={{ flex: 1, gap: 2 }}><H3>Photos from today</H3><Muted>Kept as a moment of the day, in your Journal.</Muted></View>
        </Row>
        <PhotoPicker photos={d.photos} onPick={(from) => void addPhotos(from)} onRemove={(u) => change({ photos: d.photos.filter((x) => x !== u) })} />
        {d.photos.length ? <Field value={d.caption} onChangeText={(caption) => change({ caption })} accessibilityLabel="About the photos" placeholder="A line about it, if you like" /> : null}
      </Card>

      <WordsCard title="Empty your head" line="To-dos, worries, ideas for tomorrow. Magnus files them, so you don't have to hold them overnight." hint="Call the bank, that trip idea…" label="Empty your head"
        value={d.dump} live={dict.listening && into === "dump" ? dict.live : null} onChange={(dump) => change({ dump })} onMic={() => void mic("dump")} icon="brain" />

      <Button title={nothing ? "Close without writing" : "Close the day"} kind={nothing ? "secondary" : "primary"} busy={busy} onPress={() => void finish()} />
      {busy ? <Muted style={{ textAlign: "center" }}>Magnus is reading your day…</Muted> : null}
    </>
  );
}

const joined = (before: string, heard: string) => [before.trim(), heard].filter(Boolean).join("\n");

/** A box to type or talk into. `live` is what's being heard right now, or null when it isn't listening. */
function WordsCard({ icon, title, line, hint, label, value, live, onChange, onMic }: {
  icon: React.ComponentProps<typeof Icon>["name"]; title: string; line: string; hint: string; label: string; value: string; live: string | null;
  onChange: (text: string) => void; onMic: () => void;
}) {
  const t = useTheme();
  const listening = live != null;
  return (
    <Card style={{ gap: 12, marginTop: 4 }}>
      <Row gap={12} style={{ alignItems: "flex-start" }}>
        <Icon name={icon} size={22} style={{ marginTop: 1 }} />
        <View style={{ flex: 1, gap: 2 }}><H3>{title}</H3><Muted>{line}</Muted></View>
      </Row>
      {listening ? (
        <Body style={{ minHeight: 76 }} color={live ? t.ink : t.muted}>{joined(value, live) || "Take your time. Pauses are fine."}</Body>
      ) : (
        <TextInput value={value} onChangeText={onChange} multiline placeholder={hint} placeholderTextColor={t.muted} accessibilityLabel={label}
          style={{ minHeight: 76, maxHeight: 240, textAlignVertical: "top", padding: 0, color: t.ink, fontFamily: font.body, fontSize: 17, lineHeight: 25 }} />
      )}
      <Button small kind={listening ? "danger" : "secondary"} icon={listening ? "stop" : "microphone"} title={listening ? "Stop" : "Say it instead"} onPress={onMic} style={{ alignSelf: "flex-start" }} />
    </Card>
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
      {dumpId ? <><OffYourMind clientId={dumpId} /><JournalCandidates /></> : null}
      {closed?.recall ? <RecallCard r={closed.recall} /> : null}
      {tomorrow.length ? (
        <Card>
          <H2>Tomorrow starts with</H2>
          {tomorrow.map((i) => <Row key={`${i.at}${i.title}`} gap={12} style={{ minHeight: 30 }}><Mono style={{ width: 52 }}>{i.at ? hhmm(new Date(i.at)) : ""}</Mono><Body style={{ flex: 1 }} numberOfLines={1}>{i.title}</Body></Row>)}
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
