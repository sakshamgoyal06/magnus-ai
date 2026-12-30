import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { CoachOut, GoalInput, PathCoach, PlanDraft } from "../ai/path.js";
import type { Db } from "../db/db.js";
import { WEEKDAYS } from "../domain/comebacks.js";
import type { Goal } from "../domain/goals.js";
import { describeHistory, goalHistory } from "../domain/newYear.js";
import {
  CHANGE_KINDS, changePath, keepPlan, lockPath, goalsToSetUp, makeMilestones, makeTracks, pathView, PathError, pathViews, reachMilestone, reopenMilestone, restartPath, setMilestones, setSteps, tickPath,
} from "../domain/path.js";
import { BUILT_IN_QUESTIONS, builtInNext, builtInPlan } from "../domain/pathBuiltIn.js";
import { countResult, editLog, finishResult, logGoal, removeLog } from "../domain/goalResults.js";
import { listLists } from "../domain/lists.js";
import { goalDays, layOut, sound, TRACK_KINDS } from "../domain/pathPlan.js";
import { listProfile } from "../domain/profile.js";
import { cleanDays, PARTS } from "../domain/rhythm.js";
import { tryRoutine } from "../domain/routines.js";
import { localDate } from "../domain/time.js";
import { ListName, Pillar, Rating } from "../domain/types.js";
import { recordUsage } from "../domain/usage.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const line = z.string().max(300);
const Days = z.array(z.enum(WEEKDAYS)).min(1).max(7);
const Clock = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/);
const Minutes = z.number().int().min(5).max(240);
const GoalBody = z.object({ id: z.string().uuid().nullish(), pillar: Pillar, title: z.string().trim().min(1).max(200), why: line.nullish(), measure: line.nullish(), due: date });
const StepBody = z.object({ id: z.string().max(40).nullish(), title: z.string().trim().min(1).max(300), minutes: z.number().min(1).max(240), times: z.number().min(1).max(200) });
const MilestoneBody = z.object({ id: z.string().max(40).nullish(), title: z.string().trim().min(1).max(300), proof: line.nullish(), sessions: z.number().min(0).max(400), steps: z.array(StepBody).max(20).optional(),
  measure: z.object({ track: z.string().max(40), at: z.number().finite() }).nullish(), side: z.boolean().optional() });
const TrackBody = z.object({
  id: z.string().min(1).max(40), kind: z.enum(TRACK_KINDS), label: z.string().trim().min(1).max(80), unit: z.string().max(30).nullish(), list: ListName.nullish(),
  from: z.number().finite().nullish(), health: z.literal("weight").nullish(),
});
const Tracks = z.array(TrackBody).max(4).optional();
const Key = z.string().min(8).max(80);
const Amount = z.number().finite().min(0).max(1e9);
const IfThen = z.object({ if: line, then: line });

/** A goal's path: the journey that breaks it down and locks it in, the step for today, milestones, and changing the plan. */
export function pathRoutes(r: Router, h: Handler, deps: { db: Db; coach: PathCoach | null; tz: () => string; now: () => Date; limit: () => Promise<void> }) {
  const { db } = deps;
  const ctx = () => ({ tz: deps.tz(), now: deps.now() });
  const today = () => localDate(deps.now(), deps.tz());
  /** Turn a rule broken by the request into a message the app can show. */
  const guard = (fn: (req: Request, res: Response) => Promise<unknown>) => h(async (req, res) => {
    try { await fn(req, res); } catch (e) {
      if (!(e instanceof PathError)) throw e;
      res.status(409).json({ error: e.message });
    }
  });
  const id = (req: Request) => z.string().uuid().parse(req.params.id);

  /** Ask Magnus, or null when he can't answer (no key, at today's limit, an error): the caller has a built-in answer. */
  async function ask<T>(kind: string, fn: (c: PathCoach) => Promise<CoachOut<T>>): Promise<T | null> {
    if (!deps.coach) return null;
    try { await deps.limit(); } catch { return null; }
    try {
      const o = await fn(deps.coach);
      await recordUsage(db, kind, o.model, o.usage, today());
      return o.out;
    } catch (e) {
      console.error(`${kind} failed`, e instanceof Error ? e.message : e);
      return null;
    }
  }

  type Existing = Goal & { milestones?: string[]; habit?: { action: string } | null; minimum?: string | null; fail_safe?: { if: string; then: string } | null; built_on?: string | null };
  /** Everything worth knowing about the goal: what they already chose for it, about them, and how it has gone. */
  async function describe(g: z.infer<typeof GoalBody>): Promise<{ input: GoalInput; saved: Existing | null }> {
    const [saved] = g.id ? await db.query<Existing>(`select * from goals where id = $1`, [g.id]) : [];
    const note = (await listProfile(db)).find((n) => n.topic === g.pillar);
    const past = g.id ? await goalHistory(db, g.id, today()) : null;
    const older = saved?.built_on ? await goalHistory(db, saved.built_on, today()) : null;
    return {
      saved: saved ?? null,
      input: {
        pillar: g.pillar, title: g.title, why: g.why, measure: g.measure, today: today(), by: g.due,
        context: [note?.now_text, note?.matters].filter((s): s is string => !!s?.trim()).map((s) => s.slice(0, 400)),
        already: [
          ...(saved?.milestones?.length ? [`milestones: ${saved.milestones.join("; ")}`] : []), ...(saved?.habit?.action ? [`steady action: ${saved.habit.action}`] : []),
          ...(saved?.minimum ? [`bad-day version: ${saved.minimum}`] : []), ...(saved?.fail_safe ? [`if ${saved.fail_safe.if}, then ${saved.fail_safe.then}`] : []),
        ],
        lists: (await listLists(db)).map((l) => ({ slug: l.slug, name: l.name })),
        history: [...(older ? describeHistory(older) : []), ...(past && (past.done || past.slipped || past.dropped) ? describeHistory(past) : [])],
      },
    };
  }

  /** The plan with its dates, and what the days they picked would look like in a real week. */
  async function laidOut(p: PlanDraft["milestones"] | z.infer<typeof MilestoneBody>[], b: { tracks?: z.infer<typeof TrackBody>[]; days: z.infer<typeof Days>; due: string; minutes: number; part?: z.infer<typeof PartBody>; at?: string | null; goalId?: string | null }) {
    const { milestones, ...fit } = layOut(sound(makeMilestones(p), makeTracks(b.tracks)), cleanDays(b.days), today(), b.due);
    return { milestones, fit, week: await tryRoutine(db, { days: b.days, minutes: b.minutes, part: b.part ?? null, at: b.at ?? null, goalId: b.goalId ?? null }, ctx()) };
  }
  const PartBody = z.enum(PARTS).nullish();
  const When = { days: Days, minutes: Minutes, part: PartBody, at: Clock.nullish() };

  r.get("/paths/setup", h(async (_req, res) => { res.json({ goals: await goalsToSetUp(db) }); }));
  r.get("/paths", h(async (_req, res) => { res.json({ paths: await pathViews(db, ctx()) }); }));

  // ---- the journey
  r.post("/paths/questions", h(async (req, res) => {
    const { goal } = z.object({ goal: GoalBody }).parse(req.body);
    const { input } = await describe(goal);
    const out = await ask("path_questions", (c) => c.questions(input));
    res.json({ questions: out ?? BUILT_IN_QUESTIONS, by: out ? "magnus" : "built_in" });
  }));

  r.post("/paths/draft", h(async (req, res) => {
    const b = z.object({ goal: GoalBody, ...When, answers: z.array(z.object({ q: line, a: line })).max(6).default([]), feedback: z.string().max(500).nullish() }).parse(req.body);
    const { input, saved } = await describe(b.goal);
    const pace = { daysPerWeek: b.days.length, minutes: b.minutes, sessions: Math.max(1, goalDays(b.days, today(), b.goal.due)) };
    const out = await ask("path_plan", (c) => c.plan({ ...input, ...pace, answers: b.answers, feedback: b.feedback }));
    const plan = out ?? builtInPlan({
      title: b.goal.title, measure: b.goal.measure, milestones: saved?.milestones, action: saved?.habit?.action, small: saved?.minimum, obstacle: saved?.fail_safe,
    }, pace, input.pillar);
    res.json({ ...(await laidOut(plan.milestones, { ...b, tracks: plan.tracks, due: b.goal.due, goalId: b.goal.id })), small: plan.small, obstacles: plan.obstacles,
      tracks: plan.tracks ?? [], byWorkout: !!plan.byWorkout, doneMeans: plan.doneMeans || b.goal.measure || null, by: out ? "magnus" : "built_in" });
  }));

  // Dates and the week again after they change a milestone, a step, the days or the date. Plain code, so it's quick.
  r.post("/paths/fit", h(async (req, res) => {
    const b = z.object({ milestones: z.array(MilestoneBody).min(1).max(8), due: date, goalId: z.string().uuid().nullish(), tracks: Tracks, ...When }).parse(req.body);
    res.json(await laidOut(b.milestones, b));
  }));

  r.post("/paths", guard(async (req, res) => {
    const b = z.object({
      lockKey: z.string().min(8).max(80), goal: GoalBody, milestones: z.array(MilestoneBody).min(1).max(8), ...When,
      small: line.nullish(), obstacle: IfThen.nullish(), witness: z.string().max(80).nullish(), tracks: Tracks, byWorkout: z.boolean().optional(),
    }).parse(req.body);
    res.status(201).json(await lockPath(db, b, ctx()));
  }));

  // ---- one path
  r.get("/paths/:id", h(async (req, res) => {
    const v = await pathView(db, id(req), ctx());
    if (!v) { res.status(404).json({ error: "This goal has no path yet" }); return; }
    res.json(v);
  }));
  r.post("/paths/:id/tick", guard(async (req, res) => {
    const b = z.object({ kind: z.enum(["step", "small"]).nullable(), day: date.optional(), had: z.number().int().min(0).optional() }).parse(req.body);
    res.json(await tickPath(db, id(req), b.kind, ctx(), b));
  }));
  r.post("/paths/:id/reached", guard(async (req, res) => { 
    const b = z.object({ milestoneId: z.string().max(40).optional() }).parse(req.body ?? {});
    res.json(await reachMilestone(db, id(req), ctx(), b.milestoneId));
  }));
  r.post("/paths/:id/reopen", guard(async (req, res) => {
    const b = z.object({ milestoneId: z.string().max(40) }).parse(req.body);
    res.json(await reopenMilestone(db, id(req), b.milestoneId, ctx()));
  }));
  r.put("/paths/:id/milestones", guard(async (req, res) => {
    const b = z.object({ milestones: z.array(MilestoneBody).min(1).max(10), tracks: Tracks, measure: line.nullable().optional(), byWorkout: z.boolean().optional() }).parse(req.body);
    res.json(await setMilestones(db, id(req), b, ctx()));
  }));

  // ---- what they did, and what they finished
  const logId = (req: Request) => z.string().uuid().parse(req.params.logId);
  r.post("/paths/:id/log", guard(async (req, res) => {
    const b = z.object({
      key: Key, note: z.string().max(8000).nullish(), amount: Amount.nullish(), trackId: z.string().max(40).nullish(), itemId: z.string().uuid().nullish(),
      day: date.nullish(), tick: z.enum(["step", "small"]).nullish(), had: z.number().int().min(0).optional(),
    }).parse(req.body);
    res.json((await logGoal(db, id(req), b, ctx())).path);
  }));
  r.patch("/paths/:id/log/:logId", guard(async (req, res) => {
    const b = z.object({ note: z.string().max(8000).nullable().optional(), amount: Amount.nullable().optional() }).parse(req.body);
    res.json(await editLog(db, id(req), logId(req), b, ctx()));
  }));
  r.delete("/paths/:id/log/:logId", guard(async (req, res) => { res.json(await removeLog(db, id(req), logId(req), ctx())); }));
  r.post("/paths/:id/results", guard(async (req, res) => {
    const b = z.object({
      key: Key, itemId: z.string().uuid().nullish(), title: z.string().max(300).nullish(), text: z.string().max(20_000).nullable().optional(), rating: Rating.nullish(),
      trackId: z.string().max(40).nullish(), day: date.nullish(), tick: z.boolean().optional(), had: z.number().int().min(0).optional(),
    }).parse(req.body);
    const out = await finishResult(db, id(req), b, ctx());
    res.json({ path: out.path, item: out.item });
  }));
  r.put("/paths/:id/results/:itemId", guard(async (req, res) => {
    const b = z.object({ count: z.boolean() }).parse(req.body);
    res.json(await countResult(db, id(req), z.string().uuid().parse(req.params.itemId), b.count, ctx()));
  }));
  r.put("/paths/:id/steps", guard(async (req, res) => {
    const b = z.object({ steps: z.array(StepBody).min(1).max(20) }).parse(req.body);
    res.json(await setSteps(db, id(req), b.steps, ctx()));
  }));
  r.post("/paths/:id/keep", guard(async (req, res) => { res.json(await keepPlan(db, id(req), ctx())); }));
  r.post("/paths/:id/restart", guard(async (req, res) => { res.json(await restartPath(db, id(req), ctx())); }));

  // Steps for the stretch that has just opened, from how the last one went. Only a draft: PUT steps locks it.
  r.post("/paths/:id/next", guard(async (req, res) => {
    const b = z.object({ feedback: z.string().max(500).nullish() }).parse(req.body ?? {});
    const v = await pathView(db, id(req), ctx());
    const m = v?.milestones.find((x) => x.id === v.currentId);
    if (!v || !m) throw new PathError("There's no next milestone to plan");
    const { input } = await describe({ id: v.goal.id, pillar: v.goal.pillar, title: v.goal.title, why: v.goal.why, measure: v.goal.measure, due: v.goal.due_date ?? m.due });
    const seen = v.strip.filter((s) => s !== "off" && s !== "ahead");
    const pace = { daysPerWeek: v.days.length, minutes: v.minutes ?? 30, sessions: m.sessions };
    const out = await ask("path_next", (c) => c.next({
      ...input, already: [], ...pace, feedback: b.feedback, milestone: { title: m.title, proof: m.proof }, reached: v.milestones.filter((x) => x.reached_on).map((x) => x.title),
      done: v.milestones.flatMap((x) => x.steps).filter((s) => s.done).map((s) => `${s.title}${s.done > 1 ? ` (${s.done} times)` : ""}`).slice(-15),
      changed: v.changes.map((c) => `${c.line}${c.reason ? ` Their reason: ${c.reason}` : ""}`).slice(-4),
      missedNote: seen.length ? `In the last two weeks they turned up on ${seen.filter((s) => s !== "missed").length} of ${seen.length} goal days, ${seen.filter((s) => s === "small").length} of them with the small version.` : null,
    }));
    res.json({ steps: out ?? builtInNext(m.title, pace), by: out ? "magnus" : "built_in" });
  }));

  r.post("/paths/:id/change", guard(async (req, res) => {
    const b = z.object({ kind: z.enum(CHANGE_KINDS), reason: line.nullish(), had: z.number().int().min(0).optional() }).parse(req.body);
    const v = b.kind === "smaller" ? await pathView(db, id(req), ctx()) : null;
    const s = v?.step;
    const steps = s ? await ask("path_split", (c) => c.split({
      goal: v.goal.title, milestone: v.milestones.find((m) => m.id === v.currentId)!.title, step: s.title, minutes: s.minutes, times: s.times - s.go + 1, reason: b.reason, small: v.small,
    })) : null;
    res.json(await changePath(db, id(req), { ...b, steps: steps ?? undefined }, ctx()));
  }));
}
