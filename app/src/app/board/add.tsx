import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { Icon } from "../../components/Icon";
import { CardPicture, friendlyError, pickPicture } from "../../components/BoardBits";
import { Body, Button, Chip, Field, H1, H3, Label, Muted, Notice, PillarMark, Row, Screen, Sheet } from "../../components/ui";
import { api } from "../../lib/api";
import { boardApi, newCardId, PillarFullError, type Board, type BoardCard, type Woop } from "../../lib/board";
import { useCached } from "../../lib/hooks";
import { PILLAR_LABEL, PILLARS, useTheme, type Pillar } from "../../lib/theme";
import type { Goal, Season } from "../../lib/types";

/**
 * Add a picture to the Board in two steps: which goal (or a dream), then two tap questions: what could
 * get in the way, and "if that happens, then I'll...". Also used to add or change the plan on a card (?cardId=).
 */
export default function AddCard() {
  const t = useTheme();
  const params = useLocalSearchParams<{ goalId?: string; pillar?: string; cardId?: string }>();
  const goals = useCached<{ goals: Goal[]; season: Season | null }>("goals", () => api.goals());
  const board = useCached<Board>("board", () => boardApi.board(), ["board"]);
  const existing: BoardCard | undefined = params.cardId ? [...(board.data?.cards ?? []), ...(board.data?.later ?? []), ...(board.data?.cameTrue ?? [])].find((c) => c.id === params.cardId) : undefined;

  const [picture, setPicture] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2>(params.goalId || params.cardId ? 2 : 1);
  const [goalId, setGoalId] = useState<string | null>(params.goalId ?? null);
  const [dream, setDream] = useState(false);
  const [dreamName, setDreamName] = useState("");
  const [dreamPillar, setDreamPillar] = useState<Pillar | null>((params.pillar as Pillar | undefined) ?? null);
  const [woop, setWoop] = useState<Woop>({});
  const [busy, setBusy] = useState(false);
  const [full, setFull] = useState<PillarFullError | null>(null);
  const clientId = useRef(newCardId()).current;
  const asked = useRef(false);

  // A new card starts with the picture.
  useEffect(() => {
    if (params.cardId || asked.current) return;
    asked.current = true;
    void pickPicture().then((uri) => { if (uri) setPicture(uri); else if (!picture) router.back(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (existing && !woop.obstacle && !woop.plan) setWoop(existing.woop ?? {}); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [existing?.id]);

  const allGoals = (goals.data?.goals ?? []).filter((g) => g.status === "focus" || g.status === "waiting");
  const goal = allGoals.find((g) => g.id === goalId) ?? null;
  const pillar: Pillar | null = existing?.pillar ?? goal?.pillar ?? dreamPillar;
  const title = existing?.title ?? goal?.title ?? dreamName.trim();
  const countOn = (p: Pillar) => (board.data?.cards ?? []).filter((c) => c.pillar === p).length;
  const per = board.data?.perPillar ?? 3;

  const header = (
    <Row style={{ paddingHorizontal: 16, paddingVertical: 8, justifyContent: "space-between" }}>
      <Pressable onPress={() => (step === 2 && !params.goalId && !params.cardId ? setStep(1) : router.back())} hitSlop={12} accessibilityLabel="Back">
        <Icon name="arrow-left" size={24} color={t.ink} />
      </Pressable>
      {!params.cardId ? <Muted>{step} of 2</Muted> : null}
    </Row>
  );

  async function save(opts: { placement?: "board" | "later"; swapOutId?: string | null; skipQuestions?: boolean } = {}) {
    const w = opts.skipQuestions ? null : woop;
    setBusy(true);
    try {
      if (existing) {
        await boardApi.update(existing.id, { woop: w ?? {} });
        router.back();
        return;
      }
      const card = await boardApi.add({
        clientId, pictureUri: picture, goalId, pillar: goalId ? null : pillar, title: goalId ? null : title,
        woop: w, placement: opts.placement, swapOutId: opts.swapOutId,
      });
      router.replace({ pathname: "/board/[id]", params: { id: card.id } });
    } catch (e) {
      if (e instanceof PillarFullError) { setFull(e); return; }
      Alert.alert("Not pinned yet", friendlyError(e));
    } finally {
      setBusy(false);
    }
  }

  if (step === 1) {
    return (
      <Screen header={header}>
        {picture ? <CardPicture card={{ imageUrl: picture, image_path: picture, pillar: pillar ?? "joy" }} style={{ height: 180 }} /> : null}
        <H1>Which goal is this for?</H1>
        {PILLARS.map((p) => {
          const mine = allGoals.filter((g) => g.pillar === p);
          if (!mine.length) return null;
          const isFull = countOn(p) >= per;
          return (
            <View key={p} style={{ gap: 6 }}>
              <Row><PillarMark pillar={p} /><Label>{PILLAR_LABEL[p]}{isFull ? " · full" : countOn(p) === per - 1 ? " · 1 spot left" : ""}</Label></Row>
              <Row gap={8} style={{ flexWrap: "wrap" }}>
                {mine.map((g) => <Chip key={g.id} label={g.title} selected={goalId === g.id} pillar={p} onPress={() => { setGoalId(g.id); setDream(false); }} />)}
              </Row>
            </View>
          );
        })}
        <Notice icon="cloud" title="Just a dream, no goal yet" line="You can turn it into a goal later." onPress={() => { setDream(true); setGoalId(null); }}
          right={<Icon name={dream ? "check-circle" : "circle"} size={24} color={dream ? t.ink : t.line} />} />
        {dream ? (
          <View style={{ gap: 8 }}>
            <Field label="What is it?" value={dreamName} onChangeText={setDreamName} placeholder="Play guitar again" maxLength={200} />
            <Label>Pillar</Label>
            <Row gap={8} style={{ flexWrap: "wrap" }}>
              {PILLARS.map((p) => <Chip key={p} label={PILLAR_LABEL[p]} selected={dreamPillar === p} pillar={p} onPress={() => setDreamPillar(p)} />)}
            </Row>
          </View>
        ) : null}
        <Button title="Next" disabled={!(goalId || (dream && dreamName.trim() && dreamPillar))} onPress={() => setStep(2)} />
      </Screen>
    );
  }

  return (
    <Screen header={header}>
      {pillar ? (
        <Row><PillarMark pillar={pillar} /><Label>{PILLAR_LABEL[pillar]}</Label><Body style={{ flex: 1 }} numberOfLines={1}>{title}</Body></Row>
      ) : null}
      <Questions
        key={`${goalId ?? ""}-${title}`}
        goalId={goalId ?? existing?.goal_id ?? null} pillar={pillar ?? "joy"} title={title}
        woop={woop} onChange={setWoop}
      />
      <Button title={existing ? "Save plan" : "Pin to board"} busy={busy} onPress={() => void save()} />
      {!existing ? <Button title="Skip questions for now" kind="ghost" disabled={busy} onPress={() => void save({ skipQuestions: true })} /> : null}

      <Sheet visible={!!full} onClose={() => setFull(null)} title={full?.message}>
        <Muted>{per} cards keeps the board focused. Swap one out, or keep this picture for later.</Muted>
        {full?.cards.map((c) => (
          <Row key={c.id}>
            <Body style={{ flex: 1 }}>{c.title}</Body>
            <Button small kind="secondary" title="Swap" onPress={() => { const id = c.id; setFull(null); void save({ swapOutId: id }); }} />
          </Row>
        ))}
        <Muted>A swapped card goes to Later, not the bin. It comes back at the season review.</Muted>
        <Button title="Keep on Later shelf" onPress={() => { setFull(null); void save({ placement: "later" }); }} />
        {!goalId ? <Button title="Pick another pillar" kind="ghost" onPress={() => { setFull(null); setStep(1); }} /> : null}
      </Sheet>
    </Screen>
  );
}

/** The two tap questions. Magnus writes the chips; after 4 s the built-in three show instead. */
function Questions({ goalId, pillar, title, woop, onChange }: {
  goalId: string | null; pillar: Pillar; title: string; woop: Woop; onChange: (w: Woop) => void;
}) {
  const [obstacles, setObstacles] = useState<string[] | null>(null);
  const [plans, setPlans] = useState<string[] | null>(null);
  const [ownObstacle, setOwnObstacle] = useState(false);
  const [ownPlan, setOwnPlan] = useState(false);

  useEffect(() => {
    void boardApi.suggest({ stage: "obstacles", goalId, pillar, title }).then((r) => setObstacles(r.chips));
  }, [goalId, pillar, title]);
  useEffect(() => {
    if (!woop.obstacle) { setPlans(null); return; }
    setPlans(null);
    void boardApi.suggest({ stage: "plans", goalId, pillar, title, obstacle: woop.obstacle }).then((r) => setPlans(r.chips));
  }, [goalId, pillar, title, woop.obstacle]);

  const obstacleChips = [...new Set([...(obstacles ?? []), ...(woop.obstacle && !(obstacles ?? []).includes(woop.obstacle) && !ownObstacle ? [woop.obstacle] : [])])];
  const planChips = [...new Set([...(plans ?? []), ...(woop.plan && !(plans ?? []).includes(woop.plan) && !ownPlan ? [woop.plan] : [])])];

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 8 }}>
        <H3>What could get in the way?</H3>
        {obstacles == null ? <Muted>Magnus is thinking…</Muted> : null}
        <Row gap={8} style={{ flexWrap: "wrap" }}>
          {obstacleChips.map((o) => (
            <Chip key={o} label={o} selected={!ownObstacle && woop.obstacle === o} onPress={() => { setOwnObstacle(false); onChange({ ...woop, obstacle: o, obstacleWords: null, plan: null, planWords: null }); }} />
          ))}
          <Chip label="Say it myself" selected={ownObstacle} onPress={() => { setOwnObstacle(true); onChange({ ...woop, obstacle: null, obstacleWords: null, plan: null, planWords: null }); }} />
        </Row>
        {ownObstacle ? (
          <Field
            value={woop.obstacleWords ?? ""} placeholder="What usually gets in the way?" maxLength={300}
            onChangeText={(v) => onChange({ ...woop, obstacleWords: v, obstacle: v.trim() || null })}
          />
        ) : null}
      </View>

      {woop.obstacle ? (
        <View style={{ gap: 8 }}>
          <H3>If that happens, then I'll…</H3>
          {plans == null ? <Muted>Magnus is thinking…</Muted> : null}
          <View style={{ gap: 8 }}>
            {planChips.map((p) => (
              <Chip key={p} label={p} selected={!ownPlan && woop.plan === p} onPress={() => { setOwnPlan(false); onChange({ ...woop, plan: p, planWords: null }); }} />
            ))}
            <Row><Chip label="Say it myself" selected={ownPlan} onPress={() => { setOwnPlan(true); onChange({ ...woop, plan: null, planWords: null }); }} /></Row>
          </View>
          {ownPlan ? (
            <Field
              value={woop.planWords ?? ""} placeholder="then I'll…" maxLength={300}
              onChangeText={(v) => onChange({ ...woop, planWords: v, plan: v.trim() || null })}
            />
          ) : null}
          <Muted>Magnus writes the options; you choose.</Muted>
        </View>
      ) : null}
    </View>
  );
}
