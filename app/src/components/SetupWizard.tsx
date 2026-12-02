import React, { useEffect, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { api } from "../lib/api";
import { setKv } from "../lib/db";
import { scheduleRhythm } from "../lib/notify";
import { font, PILLAR_LABEL, PILLARS, useTheme, type Pillar } from "../lib/theme";
import { LIST_META, LISTS, type DayTimes, type Goal, type Season } from "../lib/types";
import { Body, Button, Card, Chip, Field, H1, H3, Label, Muted, PillarDot, Row } from "./ui";

const STEPS = ["North star", "Pillar order", "Focus goals", "Non-negotiables", "Joy", "Your day", "Check"] as const;
const DEFAULT_DAY: DayTimes = { wake: "06:30", workStart: "10:00", workEnd: "19:00", brief: "07:30", shutdown: "21:30" };
const PILLAR_HINT: Record<Pillar, string> = {
  health: "Body, sleep, movement. Your score comes from the health app.",
  wealth: "Work, money, building things.",
  wisdom: "Reading, learning, thinking.",
  joy: "People, play, the things you love. A tank, not a score.",
};

interface Draft {
  northStar: string;
  order: Pillar[];
  focus: Record<Pillar, { id?: string; title: string; why: string; measure: string }>;
  nonNeg: { title: string; when: string }[];
  joy: string[];
  day: DayTimes;
}

/**
 * The 7-step season setup: north star, pillar order, one focus goal per pillar, non-negotiables,
 * the Joy fingerprint, the day's times, and a check. Pre-filled from goals imported from Notion.
 */
export function SetupWizard({ onDone, onSkip }: { onDone: () => void; onSkip?: () => void }) {
  const t = useTheme();
  const [step, setStep] = useState(0);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [saving, setSaving] = useState(false);
  const [d, setD] = useState<Draft>({
    northStar: "", order: ["wealth", "health", "wisdom", "joy"],
    focus: { health: { title: "", why: "", measure: "" }, wealth: { title: "", why: "", measure: "" }, wisdom: { title: "", why: "", measure: "" }, joy: { title: "", why: "", measure: "" } },
    nonNeg: [{ title: "", when: "" }, { title: "", when: "" }, { title: "", when: "" }],
    joy: [], day: DEFAULT_DAY,
  });

  useEffect(() => {
    api.goals().then(({ goals: gs, season }) => {
      setGoals(gs);
      setD((cur) => {
        const focus = { ...cur.focus };
        for (const p of PILLARS) {
          const g = gs.find((x) => x.pillar === p && x.status === "focus") ?? gs.find((x) => x.pillar === p && x.status === "waiting");
          if (g) focus[p] = { id: g.id, title: g.title, why: g.why ?? "", measure: g.measure ?? "" };
        }
        if (!season) return { ...cur, focus };
        const nn = [...season.non_negotiables.map((n) => ({ title: n.title, when: n.when })), { title: "", when: "" }, { title: "", when: "" }, { title: "", when: "" }].slice(0, 3);
        return { northStar: season.north_star ?? "", order: season.pillar_order, focus, nonNeg: nn, joy: season.joy_picks, day: season.day };
      });
    }).catch(() => {});
  }, []);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((cur) => ({ ...cur, [k]: v }));
  const move = (i: number, dir: -1 | 1) => {
    const o = [...d.order]; const j = i + dir;
    if (j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j]!, o[i]!];
    set("order", o);
  };

  async function save() {
    setSaving(true);
    try {
      for (const p of PILLARS) {
        const f = d.focus[p];
        if (!f.title.trim()) continue;
        const g = await api.saveGoal({ id: f.id, pillar: p, title: f.title.trim(), why: f.why.trim() || null, measure: f.measure.trim() || null });
        if (g.status !== "focus") await api.focusGoal(g.id);
      }
      const season = await api.saveSeason({
        north_star: d.northStar.trim() || null,
        pillar_order: d.order,
        non_negotiables: d.nonNeg.filter((n) => n.title.trim()).map((n) => ({ title: n.title.trim(), when: n.when.trim() || "daily" })),
        joy_picks: d.joy,
        day: d.day,
      });
      setKv("season", season);
      await scheduleRhythm(season as Season).catch(() => {});
      onDone();
    } catch (e) {
      Alert.alert("Couldn't save", e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const last = step === STEPS.length - 1;
  const others = (p: Pillar) => goals.filter((g) => g.pillar === p && g.id !== d.focus[p].id && (g.status === "waiting" || g.status === "focus"));

  return (
    <View style={{ gap: 16 }}>
      <Row gap={4}>
        {STEPS.map((_, i) => <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i <= step ? t.ink : t.line }} />)}
      </Row>
      <Label>Step {step + 1} of {STEPS.length} · {STEPS[step]}</Label>

      {step === 0 ? (
        <>
          <H1>What's this season about?</H1>
          <Muted>One line for the next three months. It sits at the top of Today and breaks ties in What now?.</Muted>
          <Field value={d.northStar} onChangeText={(v) => set("northStar", v)} placeholder="e.g. Ship the product, get fit for the wedding" multiline />
        </>
      ) : null}

      {step === 1 ? (
        <>
          <H1>Which pillar leads?</H1>
          <Muted>Put the one that matters most this season on top. Ties go to the higher pillar.</Muted>
          {d.order.map((p, i) => (
            <Card key={p} edge={t.pillar[p]}>
              <Row>
                <Text style={{ fontFamily: font.headingBold, fontSize: 22, color: t.muted, width: 28 }}>{i + 1}</Text>
                <View style={{ flex: 1 }}>
                  <H3>{PILLAR_LABEL[p]}</H3>
                  <Muted>{PILLAR_HINT[p]}</Muted>
                </View>
                <Pressable onPress={() => move(i, -1)} hitSlop={8} accessibilityLabel={`Move ${p} up`} style={{ padding: 6 }}><Text style={{ fontSize: 18, color: i ? t.ink : t.line }}>▲</Text></Pressable>
                <Pressable onPress={() => move(i, 1)} hitSlop={8} accessibilityLabel={`Move ${p} down`} style={{ padding: 6 }}><Text style={{ fontSize: 18, color: i < 3 ? t.ink : t.line }}>▼</Text></Pressable>
              </Row>
            </Card>
          ))}
        </>
      ) : null}

      {step === 2 ? (
        <>
          <H1>One focus per pillar</H1>
          <Muted>Just one at a time. Others wait their turn. Leave a pillar blank if nothing's live there.</Muted>
          {d.order.map((p) => (
            <Card key={p} edge={t.pillar[p]}>
              <Row><PillarDot pillar={p} /><H3>{PILLAR_LABEL[p]}</H3></Row>
              <Field value={d.focus[p].title} placeholder="The one goal" onChangeText={(v) => set("focus", { ...d.focus, [p]: { ...d.focus[p], title: v, id: v === d.focus[p].title ? d.focus[p].id : d.focus[p].id } })} />
              <Field value={d.focus[p].measure} placeholder="How you'll know (optional)" onChangeText={(v) => set("focus", { ...d.focus, [p]: { ...d.focus[p], measure: v } })} />
              {others(p).length ? (
                <View style={{ gap: 6 }}>
                  <Muted>From your Notion goals:</Muted>
                  <Row style={{ flexWrap: "wrap" }}>
                    {others(p).slice(0, 6).map((g) => (
                      <Chip key={g.id} label={g.title} onPress={() => set("focus", { ...d.focus, [p]: { id: g.id, title: g.title, why: g.why ?? "", measure: g.measure ?? "" } })} />
                    ))}
                  </Row>
                </View>
              ) : null}
            </Card>
          ))}
        </>
      ) : null}

      {step === 3 ? (
        <>
          <H1>Non-negotiables</H1>
          <Muted>Up to three things that happen even on a bad day. They show on a Minimum viable day too.</Muted>
          {d.nonNeg.map((n, i) => (
            <Row key={i} gap={8}>
              <View style={{ flex: 2 }}><Field value={n.title} placeholder={["10-min walk", "Call home", "Read 10 pages"][i]} onChangeText={(v) => { const x = [...d.nonNeg]; x[i] = { ...n, title: v }; set("nonNeg", x); }} /></View>
              <View style={{ flex: 1 }}><Field value={n.when} placeholder="daily" onChangeText={(v) => { const x = [...d.nonNeg]; x[i] = { ...n, when: v }; set("nonNeg", x); }} /></View>
            </Row>
          ))}
        </>
      ) : null}

      {step === 4 ? (
        <>
          <H1>What fills your tank?</H1>
          <Muted>Pick the lists you'll actually use. Free time suggestions lean on these.</Muted>
          <Row style={{ flexWrap: "wrap" }}>
            {LISTS.map((l) => (
              <Chip key={l} label={LIST_META[l].label} selected={d.joy.includes(l)} color={t.pillar.joy}
                onPress={() => set("joy", d.joy.includes(l) ? d.joy.filter((x) => x !== l) : [...d.joy, l])} />
            ))}
          </Row>
        </>
      ) : null}

      {step === 5 ? (
        <>
          <H1>Your day</H1>
          <Muted>The brief comes at the brief time; the 2-minute shutdown at shutdown. 24-hour times.</Muted>
          {([["wake", "Wake"], ["workStart", "Work starts"], ["workEnd", "Work ends"], ["brief", "Morning brief"], ["shutdown", "Shutdown"]] as const).map(([k, label]) => (
            <Row key={k}>
              <Body style={{ flex: 1 }}>{label}</Body>
              <View style={{ width: 110 }}>
                <Field value={d.day[k]} keyboardType="numbers-and-punctuation" maxLength={5} style={{ fontFamily: font.mono, textAlign: "center" }}
                  onChangeText={(v) => set("day", { ...d.day, [k]: v })} />
              </View>
            </Row>
          ))}
        </>
      ) : null}

      {step === 6 ? (
        <>
          <H1>Here's your season</H1>
          {d.northStar ? <Card><Label>North star</Label><Body>{d.northStar}</Body></Card> : null}
          <Card>
            <Label>Focus, in order</Label>
            {d.order.map((p) => (
              <Row key={p}><PillarDot pillar={p} /><Body style={{ flex: 1 }}>{d.focus[p].title || `No ${PILLAR_LABEL[p]} focus`}</Body></Row>
            ))}
          </Card>
          {d.nonNeg.some((n) => n.title) ? (
            <Card><Label>Non-negotiables</Label>{d.nonNeg.filter((n) => n.title).map((n, i) => <Body key={i}>{n.title} · {n.when || "daily"}</Body>)}</Card>
          ) : null}
          <Card><Label>Day</Label><Body>Brief {d.day.brief} · Shutdown {d.day.shutdown}</Body></Card>
          <Muted>You can change all of this from Settings. It comes back for a check in three months.</Muted>
        </>
      ) : null}

      <Row gap={8} style={{ marginTop: 8 }}>
        {step > 0 ? <Button title="Back" kind="secondary" onPress={() => setStep(step - 1)} style={{ flex: 1 }} /> : onSkip ? <Button title="Later" kind="secondary" onPress={onSkip} style={{ flex: 1 }} /> : null}
        <Button title={last ? "Save season" : "Next"} busy={saving} onPress={() => (last ? void save() : setStep(step + 1))} style={{ flex: 2 }} />
      </Row>
    </View>
  );
}
