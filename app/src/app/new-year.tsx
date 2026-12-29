import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Alert, BackHandler, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeInUp, FadeOutUp, ZoomIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, MagnusMark, Tile, type IconName } from "../components/Icon";
import { pickPicture } from "../components/BoardBits";
import { Confetti, CountUp, Pulse, StampProgress, StampRow, Y, YBody, YButton, YCard, YChip, YField, YLabel, YTitle } from "../components/NewYearBits";
import { boardApi, PillarFullError } from "../lib/board";
import { getKv, setKv } from "../lib/db";
import { ymd } from "../lib/logic";
import {
  applyBreakdown, blankGoal, markEdited, needsPlan, ownMeasure, replanGoal, type PlanField, builtInBreakdown, DAY_SHORT, finishBody, goalReady, habitPart, habitWhen, journeyYear, LEAVE_CHIPS, LESSON_CHIPS,
  MAX_GOALS, seedGoals, toggleDay, WEEK, WORDS, yearHeadline, type Draft, type GoalChoice, type PlanGoal, type YPillar,
} from "../lib/newYear";
import { yearApi, type JourneyState, type StockPicture } from "../lib/newYearApi";
import { newId } from "../lib/sync";
import { font, PILLAR_LABEL, PILLARS } from "../lib/theme";

const PILLAR_COLOR: Record<YPillar, string> = Y.pillar;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CHOICES: { key: GoalChoice; label: string; icon: IconName; line: string }[] = [
  { key: "keep", label: "Keep going", icon: "arrow-right", line: "Carries into next year" },
  { key: "level_up", label: "Level up", icon: "trend-up", line: "A bigger version of it" },
  { key: "done", label: "Done", icon: "check", line: "Close it as a win" },
  { key: "let_go", label: "Let go", icon: "wind", line: "A decision, not a failure" },
];

const draftKey = (year: number) => `newYear.draft.${year}`;

function freshDraft(year: number): Draft {
  return {
    year, step: "intro", rating: null, wins: [], lessons: [], leave: [], choices: {}, word: "", northStar: "", goals: [], letter: "",
    finishKey: `ny-${year}-${newId()}`,
  };
}

/**
 * The New Year journey: close out the year, then set up the next one so it holds. Look back (the
 * year in numbers, wins, lessons, what stays behind), decide on each open goal, pick a word, choose up
 * to four goals and break each one down (how you'll know, quarter milestones, the steady action, the
 * minimum for bad days, an if-then fail-safe, a picture), write a letter for next December, and lock
 * it in. The draft is kept on the phone, so leaving halfway picks up where you were.
 */
export default function NewYear() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ force?: string }>();
  const [state, setState] = useState<JourneyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [d, setD] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ pictures: number; failed: number } | null>(null);
  const [burst, setBurst] = useState(0);
  const [sharpening, setSharpening] = useState<string | null>(null);
  // Pictures picked for each goal, by goal key: first from the goal's words, then from Magnus's searches.
  const [suggested, setSuggested] = useState<Record<string, StockPicture[]>>({});
  const scroll = useRef<ScrollViewInstance>(null);

  useEffect(() => {
    yearApi.journey(params.force === "1" || !journeyYear(ymd(new Date()))).then((s) => {
      setState(s);
      if (!s.year) return;
      const kept = getKv<Draft>(draftKey(s.year));
      setD(kept && kept.year === s.year ? kept : freshDraft(s.year));
      // Leaving halfway shouldn't bring the pop-up back today; it comes back tomorrow until it's done.
      if (s.review?.status !== "done") void yearApi.snooze(s.year, "later").catch(() => {});
    }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [params.force]);

  useEffect(() => { if (d) setKv(draftKey(d.year), d); }, [d]);

  const open = state?.goals ?? [];
  const steps = useMemo(() => {
    if (!d) return [] as string[];
    return [
      "intro", ...(state?.letter ? ["old_letter"] : []), "numbers", "wins", "lessons", "leave",
      ...(open.length ? ["goals"] : []), "word", "pick", ...d.goals.filter((g) => g.title.trim()).map((g) => `plan:${g.key}`), "letter", "finale",
    ];
  }, [d, state, open.length]);

  const stepIndex = d ? Math.max(0, steps.indexOf(d.step)) : 0;
  const step = steps[stepIndex] ?? "intro";

  // Android back goes a step back, not out of the journey.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (stepIndex > 0 && !saved) { go(-1); return true; }
      return false;
    });
    return () => sub.remove();
  });

  const update = (patch: Partial<Draft>) => setD((cur) => (cur ? { ...cur, ...patch } : cur));
  const updateGoal = (key: string, patch: Partial<PlanGoal> | ((g: PlanGoal) => PlanGoal)) => {
    setD((cur) => (cur ? { ...cur, goals: cur.goals.map((g) => (g.key === key ? (typeof patch === "function" ? patch(g) : { ...g, ...patch }) : g)) } : cur));
  };

  function go(dir: 1 | -1) {
    if (!d) return;
    let next = stepIndex + dir;
    // Entering the goal list: seed it from the goals they kept or levelled up.
    if (steps[next] === "pick" && dir === 1) {
      update({ goals: seedGoals(open, d.choices, d.goals, newId) });
    }
    next = Math.max(0, Math.min(steps.length - 1, next));
    void Haptics.selectionAsync();
    update({ step: steps[next]! });
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  // A goal's plan step: the built-in breakdown shows at once, then Magnus's replaces whatever they haven't typed themselves.
  useEffect(() => {
    if (!d || !step.startsWith("plan:")) return;
    const key = step.slice(5);
    const g = d.goals.find((x) => x.key === key);
    if (!g || !needsPlan(g)) return;
    const measure = ownMeasure(g);
    updateGoal(key, applyBreakdown(g, builtInBreakdown(g.pillar, g.title, measure)));
    setSharpening(key);
    const want = (pics: StockPicture[]) => { if (pics.length) setSuggested((cur) => ({ ...cur, [`${key}|${g.title}`]: pics })); };
    void yearApi.breakdown({ pillar: g.pillar, title: g.title, why: g.why || null, measure: measure || null, year: d.year, fromGoalId: g.fromId }).then((b) => {
      setSharpening((s) => (s === key ? null : s));
      if (!b) return;
      if (b.pictureQueries?.length) void yearApi.pictures({ pillar: g.pillar, title: g.title, queries: b.pictureQueries }).then(want);
      // Only if it's still the same goal: a rename since then plans it again.
      setD((cur) => cur ? {
        ...cur,
        goals: cur.goals.map((x) => x.key === key && x.title === g.title && x.pillar === g.pillar && x.why === g.why
          ? applyBreakdown(x, { ...b, habit: { ...b.habit, on: b.habit.on ?? null } }, true)
          : x),
      } : cur);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // Pictures for the goal on screen: from its own words straight away (also when coming back to a draft).
  useEffect(() => {
    if (!d || !step.startsWith("plan:")) return;
    const key = step.slice(5);
    const g = d.goals.find((x) => x.key === key);
    if (!g) return;
    // Keyed by the goal's words too, so a renamed goal gets fresh pictures.
    const k = `${key}|${g.title}`;
    if (suggested[k]?.length) return;
    void yearApi.pictures({ pillar: g.pillar, title: g.title }).then((pics) => {
      if (pics.length) setSuggested((cur) => (cur[k]?.length ? cur : { ...cur, [k]: pics }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  async function lockIn() {
    if (!d) return;
    setSaving(true);
    try {
      const body = finishBody(d, open);
      const result = await yearApi.finish(body);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setBurst((b) => b + 1);
      // Pictures go on the Board, each on its goal with the fail-safe as its if-then plan.
      const named = d.goals.filter((g) => g.title.trim());
      let pictures = 0, failed = 0;
      for (let i = 0; i < named.length; i++) {
        const g = named[i]!; const made = result.goals[i];
        if (!g.picture || !made) continue;
        const woop = g.failSafe.if && g.failSafe.then ? { obstacle: g.failSafe.if, plan: g.failSafe.then } : null;
        const add = (placement?: "later") => boardApi.add({ clientId: `${d.finishKey}-${i}`, pictureUri: g.picture, goalId: made.id, woop, placement });
        try { await add(); pictures++; } catch (e) {
          if (e instanceof PillarFullError) { try { await add("later"); pictures++; } catch { failed++; } } else failed++;
        }
      }
      setSaved({ pictures, failed });
    } catch (e) {
      Alert.alert("Couldn't lock it in", `${e instanceof Error ? e.message : String(e)}\n\nYour answers are kept. Try again in a moment.`);
    } finally {
      setSaving(false);
    }
  }

  function leave() {
    if (saved) { router.back(); return; }
    Alert.alert("Leave for now?", "Your answers are kept on this phone. Pick up where you left off any time from Goals.", [
      { text: "Stay", style: "cancel" }, { text: "Leave", onPress: () => router.back() },
    ]);
  }

  async function notThisYear() {
    if (state?.year) await yearApi.snooze(state.year, "skip").catch(() => {});
    router.back();
  }

  if (error || (state && !state.year)) {
    return (
      <View style={{ flex: 1, paddingTop: insets.top + 24, padding: 24, gap: 16 }}>
        <YTitle>{error ? "Couldn't open the journey" : "Nothing to plan right now"}</YTitle>
        <YBody>{error ?? "The New Year journey opens in mid-December."}</YBody>
        <YButton title="Back" kind="secondary" onPress={() => router.back()} />
      </View>
    );
  }
  if (!d || !state) {
    return <View style={{ flex: 1, backgroundColor: Y.bg }}><View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><Pulse><MagnusMark size={72} dyed /></Pulse></View></View>;
  }

  const year = d.year;
  const closing = year - 1;
  const named = d.goals.filter((g) => g.title.trim());
  const planGoal = step.startsWith("plan:") ? d.goals.find((g) => g.key === step.slice(5)) ?? null : null;

  // What the main button says and whether it can go on.
  let nextLabel = "Next";
  let canNext = true;
  if (step === "intro") nextLabel = "Let's go";
  if (step === "old_letter") nextLabel = "Thanks, past me";
  if (step === "leave") nextLabel = d.leave.length ? `Leave ${d.leave.length === 1 ? "it" : "them"} in ${closing}` : "Nothing to leave";
  if (step === "goals") canNext = open.every((g) => d.choices[g.id]);
  if (step === "word") nextLabel = d.word ? `${year} is ${d.word}` : "Skip the word";
  if (step === "pick") { canNext = named.length > 0; nextLabel = named.length ? `Make ${named.length === 1 ? "it" : "them"} hold` : "Add a goal first"; }
  if (planGoal) canNext = goalReady(planGoal);
  if (step === "letter") nextLabel = d.letter.trim() ? "Seal it" : "Skip the letter";

  return (
    <View style={{ flex: 1, backgroundColor: Y.bg }}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, paddingTop: insets.top }}>
        {/* Top: progress and close. */}
        <View style={{ paddingHorizontal: 16, paddingTop: 8, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <Pressable onPress={leave} hitSlop={12} accessibilityLabel="Close"><Icon name="x" size={24} color={Y.ink} /></Pressable>
            <StampProgress count={steps.length} at={stepIndex} />
          </View>
        </View>

        <ScrollView ref={scroll} contentContainerStyle={{ padding: 20, paddingBottom: 32, gap: 16 }} keyboardShouldPersistTaps="handled">
          <Animated.View key={step} entering={FadeInDown.duration(380)} style={{ gap: 16 }}>
            {step === "intro" ? <Intro closing={closing} year={year} hasGoals={open.length > 0} /> : null}
            {step === "old_letter" && state.letter ? <OldLetter letter={state.letter} /> : null}
            {step === "numbers" ? <Numbers state={state} /> : null}
            {step === "wins" ? <Wins d={d} state={state} update={update} /> : null}
            {step === "lessons" ? (
              <Pick3 title={`What did ${closing} teach you?`} line="Tap what's true or add your own. These come back when you need them." chips={LESSON_CHIPS} value={d.lessons} onChange={(lessons) => update({ lessons })} placeholder="A lesson, in your words" />
            ) : null}
            {step === "leave" ? (
              <Pick3 title={`What stays in ${closing}?`} line="Habits, worries, ways of working. Name them and leave them here." chips={LEAVE_CHIPS} value={d.leave} onChange={(leave) => update({ leave })} placeholder="Something to leave behind" />
            ) : null}
            {step === "goals" ? <OpenGoals d={d} open={open} update={update} /> : null}
            {step === "word" ? <Word d={d} update={update} year={year} /> : null}
            {step === "pick" ? <PickGoals d={d} year={year} update={update} updateGoal={updateGoal} /> : null}
            {planGoal ? <PlanStep g={planGoal} suggested={suggested[`${planGoal.key}|${planGoal.title}`] ?? []} sharpening={sharpening === planGoal.key} updateGoal={updateGoal} index={named.indexOf(planGoal)} total={named.length} /> : null}
            {step === "letter" ? <Letter d={d} update={update} year={year} /> : null}
            {step === "finale" ? <Finale d={d} year={year} saved={saved} /> : null}
          </Animated.View>
        </ScrollView>

        {/* Bottom: back, next, and on the first screen, later. */}
        <View style={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: 12 + insets.bottom, gap: 10 }}>
          {step === "finale" ? (
            saved
              ? <>
                  <YButton title="Turn one into daily steps" onPress={() => router.replace("/path/new")} />
                  <YButton title="Not now" kind="ghost" onPress={() => router.replace("/goals")} />
                </>
              : <YButton title={`Lock in ${year}`} busy={saving} onPress={() => void lockIn()} />
          ) : (
            <View style={{ flexDirection: "row", gap: 10 }}>
              {stepIndex > 0 ? <YButton title="Back" kind="secondary" onPress={() => go(-1)} style={{ flex: 1 }} /> : null}
              <YButton title={nextLabel} disabled={!canNext} onPress={() => go(1)} style={{ flex: 2.4 }} />
            </View>
          )}
          {step === "intro" ? (
            <View style={{ flexDirection: "row", justifyContent: "center", gap: 24 }}>
              <Pressable onPress={() => router.back()} hitSlop={8}><Text style={{ fontFamily: font.bodyMedium, color: Y.muted }}>Later</Text></Pressable>
              <Pressable onPress={() => void notThisYear()} hitSlop={8}><Text style={{ fontFamily: font.bodyMedium, color: Y.muted }}>Not this year</Text></Pressable>
            </View>
          ) : null}
          {step === "finale" && !saved ? <YButton title="Back" kind="ghost" onPress={() => go(-1)} /> : null}
        </View>
      </KeyboardAvoidingView>
      <Confetti burst={burst} />
    </View>
  );
}

// ---------------------------------------------------------------- steps

function Intro({ closing, year, hasGoals }: { closing: number; year: number; hasGoals: boolean }) {
  return (
    <View style={{ gap: 18, paddingTop: 24 }}>
      <StampRow size={44} />
      <Animated.View entering={FadeIn.delay(100).duration(600)}>
        <Text style={{ fontFamily: font.headingBold, fontSize: 40, color: Y.muted, textDecorationLine: "line-through" }}>{closing}</Text>
      </Animated.View>
      <Animated.View entering={ZoomIn.delay(450).springify()}>
        <Pulse><Text style={{ fontFamily: font.headingBold, fontSize: 112, lineHeight: 124, color: Y.action, letterSpacing: -4 }}>{year}</Text></Pulse>
      </Animated.View>
      <Animated.View entering={FadeInUp.delay(800).duration(500)} style={{ gap: 12 }}>
        <YTitle size={28}>Close this year properly. Make the next one count.</YTitle>
        <YBody>About 8 minutes. A look back, {hasGoals ? "a call on the goals you have, " : ""}then goals for {year} that hold up on bad days too.</YBody>
        <View style={{ gap: 8, marginTop: 4 }}>
          {([["arrow-counter-clockwise", "Look back: your year in numbers, wins and lessons"], ["target", `Choose up to ${MAX_GOALS} goals and a word for ${year}`], ["shield-check", "Break each into a steady action and a bad-day minimum"], ["lock", "Add a picture, lock it in"]] as [IconName, string][]).map(([icon, l], i) => (
            <Animated.View key={l} entering={FadeInDown.delay(1000 + i * 120)} style={{ flexDirection: "row", gap: 14, alignItems: "center" }}>
              <Icon name={icon} size={22} color={Y.ink2} />
              <YBody style={{ flex: 1 }}>{l}</YBody>
            </Animated.View>
          ))}
        </View>
      </Animated.View>
    </View>
  );
}

function OldLetter({ letter }: { letter: NonNullable<JourneyState["letter"]> }) {
  return (
    <View style={{ gap: 16, paddingTop: 12 }}>
      <YLabel>A letter from you · {letter.written}</YLabel>
      <YTitle>You wrote this a year ago.</YTitle>
      <Animated.View entering={ZoomIn.delay(200).springify()}>
        <YCard style={{ backgroundColor: Y.paper, padding: 22 }}>
          <Text style={{ fontFamily: font.body, fontSize: 17, lineHeight: 26, color: Y.paperInk }}>{letter.text}</Text>
        </YCard>
      </Animated.View>
    </View>
  );
}

function Numbers({ state }: { state: JourneyState }) {
  const s = state.stats;
  const tiles: { n: number; label: string; icon: IconName }[] = s ? [
    { n: s.daysCaptured, label: "days you showed up", icon: "calendar-dots" },
    { n: s.itemsDone, label: "things done", icon: "check-circle" },
    { n: s.captures, label: "thoughts captured", icon: "microphone" },
    { n: s.journal, label: "journal entries", icon: "notebook" },
    { n: s.goalsDone, label: "goals done", icon: "target" },
    { n: s.longestStreak, label: "day best streak", icon: "fire" },
  ] : [];
  return (
    <View style={{ gap: 16 }}>
      <YLabel>{state.closing} in numbers</YLabel>
      <YTitle>{yearHeadline(s)}</YTitle>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {tiles.map((t, i) => (
          <Animated.View key={t.label} entering={ZoomIn.delay(120 + i * 110).springify()} style={{ width: "48%", flexGrow: 1 }}>
            <YCard style={{ minHeight: 132, justifyContent: "space-between" }}>
              <Icon name={t.icon} size={24} color={Y.muted} />
              <CountUp to={t.n} delay={200 + i * 110} />
              <Text style={{ fontFamily: font.bodyMedium, fontSize: 15, color: Y.ink2 }}>{t.label}</Text>
            </YCard>
          </Animated.View>
        ))}
      </View>
      {s?.bestMonth ? (
        <Animated.View entering={FadeInUp.delay(900)}>
          <YCard><YBody>Your biggest month was <Text style={{ fontFamily: font.bodySemi, color: Y.ink }}>{MONTHS[s.bestMonth.month - 1]}</Text>, with {s.bestMonth.captures} captures.{s.cameTrue ? ` ${s.cameTrue} picture${s.cameTrue === 1 ? "" : "s"} on your Board came true.` : ""}</YBody></YCard>
        </Animated.View>
      ) : null}
    </View>
  );
}

function Wins({ d, state, update }: { d: Draft; state: JourneyState; update: (p: Partial<Draft>) => void }) {
  const chips = [...new Set([...state.doneThisYear.map((g) => g.title), ...state.cameTrue.map((c) => c.title)])].slice(0, 8);
  return (
    <View style={{ gap: 16 }}>
      <YLabel>Look back</YLabel>
      <YTitle>How was {d.year - 1}, really?</YTitle>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
          const on = d.rating != null && n <= d.rating;
          return (
            <Pressable key={n} onPress={() => { void Haptics.selectionAsync(); update({ rating: n }); }} hitSlop={4} accessibilityLabel={`${n} out of 10`}
              style={{ width: 30, height: 44, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: on ? Y.action : Y.off }}>
              <Text style={{ fontFamily: font.bodySemi, fontSize: 14, color: on ? Y.actionInk : Y.ink2 }}>{n}</Text>
            </Pressable>
          );
        })}
      </View>
      {d.rating ? <Animated.View entering={FadeIn}><YBody color={Y.action}>{d.rating >= 8 ? "A great year. Let's keep that energy." : d.rating >= 5 ? "Solid. Some good, some to learn from." : "A hard one. You're still here, planning. That matters."}</YBody></Animated.View> : null}
      <Pick3 title="What went right?" small line={chips.length ? "From your goals and Board. Tap the ones worth celebrating, add the rest." : "Big or small. Name up to six."} chips={chips} value={d.wins} onChange={(wins) => update({ wins })} placeholder="A win from this year" />
    </View>
  );
}

function Pick3({ title, line, chips, value, onChange, placeholder, small }: {
  title: string; line: string; chips: string[]; value: string[]; onChange: (v: string[]) => void; placeholder: string; small?: boolean;
}) {
  const [text, setText] = useState("");
  const all = [...new Set([...chips, ...value])];
  const add = () => {
    const v = text.trim();
    if (!v || value.length >= 6) return;
    onChange([...new Set([...value, v])]); setText("");
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };
  return (
    <View style={{ gap: 14 }}>
      {small ? <Text style={{ fontFamily: font.heading, fontSize: 22, color: Y.ink }}>{title}</Text> : <YTitle>{title}</YTitle>}
      <YBody>{line}</YBody>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {all.map((c) => (
          <YChip key={c} label={c} selected={value.includes(c)}
            onPress={() => onChange(value.includes(c) ? value.filter((x) => x !== c) : value.length < 6 ? [...value, c] : value)} />
        ))}
      </View>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
        <View style={{ flex: 1 }}><YField value={text} onChangeText={setText} placeholder={placeholder} onSubmitEditing={add} returnKeyType="done" /></View>
        <YButton title="Add" kind="secondary" onPress={add} disabled={!text.trim()} style={{ minHeight: 50 }} />
      </View>
    </View>
  );
}

function OpenGoals({ d, open, update }: { d: Draft; open: JourneyState["goals"]; update: (p: Partial<Draft>) => void }) {
  const set = (id: string, choice: GoalChoice, newTitle?: string) => {
    void Haptics.selectionAsync();
    update({ choices: { ...d.choices, [id]: { choice, newTitle: newTitle ?? d.choices[id]?.newTitle } } });
  };
  return (
    <View style={{ gap: 16 }}>
      <YLabel>Your goals right now</YLabel>
      <YTitle>Carry on, level up, or close?</YTitle>
      <YBody>Every goal gets a clear call. Letting go is a decision, and it frees room for what matters next.</YBody>
      {open.map((g, i) => {
        const c = d.choices[g.id];
        return (
          <Animated.View key={g.id} entering={FadeInDown.delay(i * 90)}>
            <YCard>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Icon name={g.pillar} size={18} color={PILLAR_COLOR[g.pillar]} />
                <YLabel color={PILLAR_COLOR[g.pillar]}>{PILLAR_LABEL[g.pillar]}{g.status === "focus" ? ", in focus" : ""}</YLabel>
              </View>
              <Text style={{ fontFamily: font.heading, fontSize: 20, color: Y.ink }}>{g.title}</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {CHOICES.map((o) => {
                  const on = c?.choice === o.key;
                  return (
                    <Pressable key={o.key} onPress={() => set(g.id, o.key)} accessibilityRole="button" accessibilityState={{ selected: on }}
                      style={{ width: "48%", flexGrow: 1, borderRadius: 14, padding: 10, gap: 2, borderWidth: 1, borderColor: on ? PILLAR_COLOR[g.pillar] : Y.cardLine, backgroundColor: on ? PILLAR_COLOR[g.pillar] + "2A" : "transparent" }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Icon name={o.icon} size={15} color={on ? PILLAR_COLOR[g.pillar] : Y.ink2} />
                        <Text style={{ fontFamily: font.bodySemi, fontSize: 15, color: Y.ink }}>{o.label}</Text>
                      </View>
                      <Text style={{ fontFamily: font.body, fontSize: 14, color: Y.muted }}>{o.line}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {c?.choice === "level_up" ? (
                <Animated.View entering={FadeIn}>
                  <YField label="The bigger version" autoFocus value={c.newTitle ?? ""} placeholder={`e.g. ${g.title}, but bigger`} onChangeText={(v) => set(g.id, "level_up", v)} />
                </Animated.View>
              ) : null}
            </YCard>
          </Animated.View>
        );
      })}
    </View>
  );
}

function Word({ d, update, year }: { d: Draft; update: (p: Partial<Draft>) => void; year: number }) {
  const [custom, setCustom] = useState(WORDS.includes(d.word) ? "" : d.word);
  return (
    <View style={{ gap: 16 }}>
      <YLabel>One word</YLabel>
      <YTitle>If {year} had one word, what would it be?</YTitle>
      <YBody>It sits on top of Today all year and breaks ties when you're choosing what to do.</YBody>
      {d.word ? (
        <Animated.View key={d.word} entering={ZoomIn.springify()} style={{ alignItems: "center", paddingVertical: 8 }}>
          <Text style={{ fontFamily: font.headingBold, fontSize: 56, lineHeight: 62, color: Y.action, letterSpacing: -1.5 }}>{d.word}</Text>
        </Animated.View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {WORDS.map((w) => <YChip key={w} big label={w} selected={d.word === w} onPress={() => { void Haptics.selectionAsync(); setCustom(""); update({ word: d.word === w ? "" : w }); }} />)}
      </View>
      <YField label="Or your own" value={custom} maxLength={24} placeholder="Your word" onChangeText={(v) => { setCustom(v); update({ word: v.trim() }); }} />
      <YField label="One line for the year (optional)" value={d.northStar} onChangeText={(v) => update({ northStar: v })} placeholder="e.g. Ship it, get strong, be there for home" multiline />
    </View>
  );
}

function PickGoals({ d, year, update, updateGoal }: {
  d: Draft; year: number; update: (p: Partial<Draft>) => void; updateGoal: (key: string, p: Partial<PlanGoal> | ((g: PlanGoal) => PlanGoal)) => void;
}) {
  const [adding, setAdding] = useState<YPillar | null>(null);
  const add = (p: YPillar) => {
    if (d.goals.length >= MAX_GOALS) return;
    const g = blankGoal(newId(), p);
    update({ goals: [...d.goals, g] });
    setAdding(null);
  };
  return (
    <View style={{ gap: 16 }}>
      <YLabel>Your {year}</YLabel>
      <YTitle>Up to {MAX_GOALS} goals. Fewer is stronger.</YTitle>
      <YBody>One big thing per pillar is plenty. Name it so you'd know on 31 December whether it happened.</YBody>
      {d.goals.map((g, i) => (
        <Animated.View key={g.key} entering={FadeInDown.delay(i * 80)} exiting={FadeOutUp}>
          <YCard>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", flex: 1 }}>
                {PILLARS.map((p) => (
                  <Pressable key={p} onPress={() => updateGoal(g.key, (x) => replanGoal(x, { pillar: p }))} hitSlop={4}
                    style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, minHeight: 34, flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: g.pillar === p ? Y.dye[p] : Y.off }}
                    accessibilityRole="button" accessibilityState={{ selected: g.pillar === p }} accessibilityLabel={PILLAR_LABEL[p]}>
                    <Icon name={p} size={16} color={g.pillar === p ? Y.onDye : PILLAR_COLOR[p]} />
                    {g.pillar === p ? <Text style={{ fontFamily: font.bodySemi, fontSize: 14, color: Y.onDye }}>{PILLAR_LABEL[p]}</Text> : null}
                  </Pressable>
                ))}
              </View>
              <Pressable onPress={() => update({ goals: d.goals.filter((x) => x.key !== g.key) })} hitSlop={10} accessibilityLabel="Remove goal"><Icon name="trash" size={18} color={Y.muted} /></Pressable>
            </View>
            {g.fromChoice ? <YLabel>{g.fromChoice === "keep" ? "Carried on" : "Levelled up"}</YLabel> : null}
            <YField value={g.title} autoFocus={!g.title} placeholder={placeholderFor(g.pillar)} onChangeText={(v) => updateGoal(g.key, (x) => replanGoal(x, { title: v }))} style={{ fontFamily: font.heading, fontSize: 19 }} />
            <YField value={g.why} placeholder="Why it matters to you (optional)" onChangeText={(v) => updateGoal(g.key, (x) => replanGoal(x, { why: v }))} />
          </YCard>
        </Animated.View>
      ))}
      {d.goals.length < MAX_GOALS ? (
        adding === null ? (
          <Pressable onPress={() => setAdding("health")} style={{ borderRadius: 20, backgroundColor: Y.off, padding: 18, alignItems: "center", gap: 4 }}>
            <Icon name="plus" size={22} color={Y.action} />
            <Text style={{ fontFamily: font.bodySemi, fontSize: 16, color: Y.action }}>{d.goals.length ? "Add another goal" : "Add your first goal"}</Text>
          </Pressable>
        ) : (
          <Animated.View entering={FadeIn}>
            <YCard>
              <YLabel>Which part of life?</YLabel>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {PILLARS.map((p) => <YChip key={p} big icon={p} label={PILLAR_LABEL[p]} color={PILLAR_COLOR[p]} onPress={() => add(p)} />)}
              </View>
            </YCard>
          </Animated.View>
        )
      ) : <YBody color={Y.muted}>That's {MAX_GOALS}. Remove one to add another.</YBody>}
    </View>
  );
}

function placeholderFor(p: YPillar): string {
  return { health: "e.g. Run a 10k under 55 min", wealth: "e.g. Launch the app to 100 paying users", wisdom: "e.g. Read 24 books", joy: "e.g. Ladakh road trip with family" }[p];
}

function PlanStep({ g, suggested, sharpening, updateGoal, index, total }: {
  g: PlanGoal; suggested: StockPicture[]; sharpening: boolean; updateGoal: (key: string, p: Partial<PlanGoal> | ((g: PlanGoal) => PlanGoal)) => void; index: number; total: number;
}) {
  const c = PILLAR_COLOR[g.pillar];
  // Typing in a field makes it theirs: Magnus's breakdown and a rename leave it alone.
  const set = (p: Partial<PlanGoal>, field?: PlanField) => updateGoal(g.key, (x) => ({ ...x, ...p, ...(field ? { edited: markEdited(x, field) } : null) }));
  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}><Tile name={g.pillar} pillar={g.pillar} kind="solid" size={36} /><YLabel color={c}>{PILLAR_LABEL[g.pillar]}, goal {index + 1} of {total}</YLabel></View>
        {sharpening ? <Animated.View entering={FadeIn}><YLabel>{g.fromId ? "Magnus is reading last year…" : "Magnus is breaking it down…"}</YLabel></Animated.View> : null}
      </View>
      <YTitle size={30}>{g.title}</YTitle>
      {g.lastTime && (g.lastTime.worked.length || g.lastTime.didnt.length) ? <LastTimeCard last={g.lastTime} color={c} levelUp={g.fromChoice === "level_up"} /> : null}

      {/* Picture: the goal's card on the Board. */}
      <Pressable onPress={() => void pickPicture().then((uri) => uri && set({ picture: uri, pictureCredit: null }))} accessibilityLabel="Add a picture"
        style={{ height: g.picture ? 180 : 92, borderRadius: 20, overflow: "hidden", borderWidth: 1, borderColor: g.picture ? c : Y.cardLine, borderStyle: g.picture ? "solid" : "dashed", alignItems: "center", justifyContent: "center", backgroundColor: Y.field }}>
        {g.picture ? <Image source={{ uri: g.picture }} style={StyleSheet.absoluteFill} contentFit="cover" /> : null}
        {g.picture
          ? <View style={{ position: "absolute", right: 10, bottom: 10, backgroundColor: Y.bg, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4 }}><Text style={{ fontFamily: font.bodySemi, color: Y.ink, fontSize: 14 }}>Change picture</Text></View>
          : <><Icon name="images" size={22} color={c} /><Text style={{ fontFamily: font.bodySemi, color: Y.ink, marginTop: 4 }}>Add a picture of where this leads</Text><Text style={{ fontFamily: font.body, color: Y.muted, fontSize: 14 }}>It goes on your Board with the plan below</Text></>}
      </Pressable>

      {g.picture && g.pictureCredit ? <YBody color={Y.muted} style={{ fontSize: 12, marginTop: -6 }}>Photo: {g.pictureCredit}</YBody> : null}
      <PicturePicks g={g} pictures={suggested} color={c} onPick={(uri, credit) => set({ picture: uri, pictureCredit: credit })} />

      <YCard>
        <YLabel color={c}>How you'll know on 31 Dec</YLabel>
        <YField value={g.measure} placeholder="A number or a clear finish line" multiline onChangeText={(v) => set({ measure: v }, "measure")} />
      </YCard>

      <YCard>
        <YLabel color={c}>Quarter by quarter</YLabel>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c + (i === 0 ? "" : "33"), alignItems: "center", justifyContent: "center" }}>
              <Text style={{ fontFamily: font.bodySemi, fontSize: 14, color: i === 0 ? Y.actionInk : Y.ink }}>Q{i + 1}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <YField value={g.milestones[i] ?? ""} placeholder={i === 3 ? "Done" : `By ${["March", "June", "September"][i]}`}
                multiline onChangeText={(v) => { const m = [...g.milestones]; m[i] = v; set({ milestones: m }, `m${i}` as PlanField); }} />
            </View>
          </View>
        ))}
        <YBody color={Y.muted} style={{ fontSize: 14 }}>Q1 is your first check. LifeOS asks how it's going when the season ends in March.</YBody>
      </YCard>

      <YCard>
        <YLabel color={c}>The steady action</YLabel>
        <YBody color={Y.muted} style={{ fontSize: 14 }}>The one thing you do again and again. It goes on your days and reminds you.</YBody>
        <YField value={g.habit.action} placeholder="e.g. Run 30 min" onChangeText={(v) => set({ habit: { ...g.habit, action: v } }, "habit")} />
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {([["day", "Daily"], ["weekday", "Weekdays"], ["week", "Pick days"]] as const).map(([k, l]) => (
            <YChip key={k} label={l} color={c} selected={g.habit.every === k}
              onPress={() => set({ habit: { ...g.habit, every: k, on: k === "week" ? (g.habit.on?.length ? g.habit.on : ["mon", "wed", "fri"]) : null } }, "habit")} />
          ))}
        </View>
        {g.habit.every === "week" ? (
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            {WEEK.map((day) => {
              const on = (g.habit.on ?? []).includes(day);
              return (
                <Pressable key={day} onPress={() => set({ habit: { ...g.habit, on: toggleDay(g.habit.on, day) } }, "habit")} accessibilityLabel={day}
                  style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: on ? c : Y.off }}>
                  <Text style={{ fontFamily: font.bodySemi, color: on ? Y.actionInk : Y.ink2 }}>{DAY_SHORT[day]}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {([["morning", "Morning"], ["afternoon", "Afternoon"], ["evening", "Evening"], ["night", "Night"]] as const).map(([k, l]) => (
            <YChip key={k} label={l} color={c} selected={habitPart(g.habit) === k} onPress={() => set({ habit: { ...g.habit, part: k } }, "habit")} />
          ))}
        </View>
        <YBody color={c} style={{ fontSize: 14 }}>{habitWhen(g.habit)}, in the {habitPart(g.habit)}. It gets a free time around your other routines.</YBody>
      </YCard>

      <YCard>
        <YLabel>Fail-safe 1 · The bad-day minimum</YLabel>
        <YBody color={Y.muted} style={{ fontSize: 14 }}>So tiny you'll do it even when everything goes wrong. It keeps the chain alive and shows on Minimum viable days.</YBody>
        <YField value={g.minimum} placeholder="e.g. Shoes on, move for 5 min" onChangeText={(v) => set({ minimum: v }, "minimum")} />
      </YCard>

      <YCard>
        <YLabel>Fail-safe 2 · If it slips</YLabel>
        <YBody color={Y.muted} style={{ fontSize: 14 }}>Decide now what you'll do when it goes wrong. Never miss twice.</YBody>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ fontFamily: font.heading, fontSize: 18, color: Y.action, width: 34 }}>If</Text>
          <View style={{ flex: 1 }}><YField value={g.failSafe.if} placeholder="I miss two days in a row" onChangeText={(v) => set({ failSafe: { ...g.failSafe, if: v } }, "failSafe")} /></View>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ fontFamily: font.heading, fontSize: 18, color: Y.action, width: 34 }}>then</Text>
          <View style={{ flex: 1 }}><YField value={g.failSafe.then} placeholder="I do the minimum first thing" onChangeText={(v) => set({ failSafe: { ...g.failSafe, then: v } }, "failSafe")} /></View>
        </View>
      </YCard>
      {!goalReady(g) ? <YBody color={Y.muted}>Add a steady action or a minimum to go on.</YBody> : null}
    </View>
  );
}

function Letter({ d, update, year }: { d: Draft; update: (p: Partial<Draft>) => void; year: number }) {
  return (
    <View style={{ gap: 16 }}>
      <YLabel>A letter to December {year}</YLabel>
      <YTitle>Write to yourself, one year from now.</YTitle>
      <YBody>What do you hope is true? What should future you remember? It stays sealed and opens in next year's journey.</YBody>
      <YCard style={{ backgroundColor: Y.paper, padding: 18 }}>
        <Text style={{ fontFamily: font.bodySemi, color: Y.paperMuted, fontSize: 14 }}>Dear me, December {year},</Text>
        <YField value={d.letter} onChangeText={(v) => update({ letter: v })} multiline placeholder="Write as much or as little as you like…"
          style={{ minHeight: 180, textAlignVertical: "top", backgroundColor: "transparent", borderWidth: 0, color: Y.paperInk, fontSize: 17, lineHeight: 25, paddingHorizontal: 0 }} />
      </YCard>
    </View>
  );
}

function Finale({ d, year, saved }: { d: Draft; year: number; saved: { pictures: number; failed: number } | null }) {
  const goals = d.goals.filter((g) => g.title.trim());
  return (
    <View style={{ gap: 16 }}>
      <View style={{ alignItems: "center", gap: 4, paddingTop: 8 }}>
        <StampRow size={30} />
        <YLabel>{saved ? "Locked in" : "Your year, on one page"}</YLabel>
        <Pulse><Text style={{ fontFamily: font.headingBold, fontSize: 84, lineHeight: 96, color: Y.action, letterSpacing: -3 }}>{year}</Text></Pulse>
        {d.word ? <Text style={{ fontFamily: font.heading, fontSize: 30, color: Y.ink }}>{d.word}</Text> : null}
        {d.northStar.trim() ? <YBody style={{ textAlign: "center" }}>“{d.northStar.trim()}”</YBody> : null}
      </View>
      {goals.map((g, i) => (
        <Animated.View key={g.key} entering={FadeInDown.delay(150 + i * 120).springify()}>
          <YCard style={{ padding: 0, overflow: "hidden", gap: 0 }}>
            {g.picture ? <Image source={{ uri: g.picture }} style={{ height: 120, width: "100%" }} contentFit="cover" /> : null}
            <View style={{ padding: 16, gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Icon name={g.pillar} size={18} color={PILLAR_COLOR[g.pillar]} /><YLabel color={PILLAR_COLOR[g.pillar]}>{PILLAR_LABEL[g.pillar]}</YLabel></View>
              <Text style={{ fontFamily: font.heading, fontSize: 21, color: Y.ink }}>{g.title}</Text>
              {g.habit.action ? <YBody><Icon name="repeat" size={13} color={Y.ink2} />  {habitWhen(g.habit)}: {g.habit.action}</YBody> : null}
              {g.minimum ? <YBody><Icon name="shield-check" size={13} color={Y.action} />  Bad day: {g.minimum}</YBody> : null}
              {g.milestones[0] ? <YBody color={Y.muted}>Q1: {g.milestones[0]}</YBody> : null}
            </View>
          </YCard>
        </Animated.View>
      ))}
      {saved ? (
        <Animated.View entering={FadeInUp.delay(300)} style={{ gap: 8 }}>
          <YTitle size={26}>{year} is set. Go get it.</YTitle>
          <YBody>Your goals are on Goals, the steady actions repeat on your days, and the minimums show on rough days.{saved.pictures ? ` ${saved.pictures} picture${saved.pictures === 1 ? " is" : "s are"} on your Board.` : ""}{d.letter.trim() ? " Your letter opens next December." : ""}</YBody>
          {saved.failed ? <YBody color={Y.critical}>{saved.failed} picture{saved.failed === 1 ? "" : "s"} didn't upload. Add {saved.failed === 1 ? "it" : "them"} from the Board.</YBody> : null}
        </Animated.View>
      ) : (
        <YBody color={Y.muted} style={{ textAlign: "center" }}>Lock it in: goals, repeating actions, a fresh season and your Board, all at once.</YBody>
      )}
    </View>
  );
}

/** "Picked for this goal": a row of openly licensed pictures matched to the goal. One tap puts it on the goal. */
function PicturePicks({ g, pictures, color, onPick }: { g: PlanGoal; pictures: StockPicture[]; color: string; onPick: (uri: string, credit: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  if (!pictures.length) return null;
  async function pick(p: StockPicture) {
    setBusy(p.id);
    try {
      const uri = await yearApi.downloadPicture(p);
      void Haptics.selectionAsync();
      setChosen(p.id);
      onPick(uri, [p.credit, p.license].filter(Boolean).join(" · "));
    } catch {
      Alert.alert("Couldn't get that picture", "Try another one, or add your own.");
    } finally {
      setBusy(null);
    }
  }
  return (
    <Animated.View entering={FadeIn} style={{ gap: 8 }}>
      <YLabel color={color}>Magnus picked these for “{g.title.length > 28 ? `${g.title.slice(0, 28)}…` : g.title}”</YLabel>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10 }}>
        {pictures.map((p) => {
          const on = chosen === p.id && !!g.picture;
          return (
            <Pressable key={p.id} onPress={() => void pick(p)} disabled={!!busy} accessibilityRole="button" accessibilityLabel={p.title ?? "Picture"}
              style={({ pressed }) => ({ width: 132, height: 88, borderRadius: 14, overflow: "hidden", borderWidth: on ? 3 : 1, borderColor: on ? color : Y.cardLine, opacity: busy && busy !== p.id ? 0.5 : pressed ? 0.85 : 1 })}>
              <Image source={{ uri: p.thumb }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} />
              {busy === p.id ? <View style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center" }]}><Text style={{ fontFamily: font.bodySemi, color: "#FFFFFF" }}>…</Text></View> : null}
            </Pressable>
          );
        })}
      </ScrollView>
      <YBody color={Y.muted} style={{ fontSize: 12 }}>Openly licensed photos. Tap one to put it on this goal, or add your own above.</YBody>
    </Animated.View>
  );
}

/** For a goal carried on: what worked and what didn't last time, read by Magnus from what actually happened. */
function LastTimeCard({ last, color, levelUp }: { last: { worked: string[]; didnt: string[] }; color: string; levelUp: boolean }) {
  return (
    <Animated.View entering={FadeInDown}>
      <YCard style={{ gap: 10 }}>
        <YLabel color={color}>{levelUp ? "What you're building on" : "Last time"}, as Magnus sees it</YLabel>
        {last.worked.map((w) => (
          <View key={`w${w}`} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
            <Text style={{ fontFamily: font.bodySemi, color: Y.pillar.health, fontSize: 16, width: 18 }}>✓</Text>
            <YBody style={{ flex: 1 }}>{w}</YBody>
          </View>
        ))}
        {last.didnt.map((w) => (
          <View key={`d${w}`} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
            <Text style={{ fontFamily: font.bodySemi, color: Y.critical, fontSize: 16, width: 18 }}>✗</Text>
            <YBody style={{ flex: 1 }}>{w}</YBody>
          </View>
        ))}
        {last.didnt.length ? <YBody color={Y.muted} style={{ fontSize: 13 }}>The plan below is built to fix what didn't work.</YBody> : null}
      </YCard>
    </Animated.View>
  );
}
