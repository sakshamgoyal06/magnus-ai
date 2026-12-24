import { PARTS } from "../domain/rhythm.js";
import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { YearCoach } from "../ai/newYear.js";
import type { Db } from "../db/db.js";
import { WEEKDAYS } from "../domain/comebacks.js";
import { describeHistory, finishJourney, goalHistory, journeyState, snoozeJourney } from "../domain/newYear.js";
import { listProfile } from "../domain/profile.js";
import { Pillar } from "../domain/types.js";
import { recordUsage } from "../domain/usage.js";
import { fallbackQueries, stockPictures, type StockPicture } from "../domain/stockPictures.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

export interface YearRouteDeps {
  db: Db; coach: YearCoach | null; today: () => string; timeZone: () => string; now: () => Date;
  /** 429 when this user or LifeOS is at today's AI limit. */
  limit: () => Promise<void>;
  /** Stock pictures for some searches (Openverse by default; tests pass their own). */
  pictures?: (queries: string[]) => Promise<StockPicture[]>;
}

const line = z.string().max(300);
const list = z.array(line).max(12);

const GoalBody = z.object({
  id: z.string().uuid().nullish(),
  builtOn: z.string().uuid().nullish(),
  pillar: Pillar,
  title: z.string().trim().min(1).max(200),
  why: line.nullish(),
  measure: line.nullish(),
  milestones: z.array(line).max(4).optional(),
  habit: z.object({
    action: line, every: z.enum(["day", "weekday", "week"]), on: z.array(z.enum(WEEKDAYS)).max(7).nullish(),
    time: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/).nullish(), part: z.enum(PARTS).nullish(),
  }).nullish(),
  minimum: line.nullish(),
  failSafe: z.object({ if: line, then: line }).nullish(),
});

/** The New Year journey: state and the year in numbers, Later / Skip, Magnus's breakdown of a goal, and Save. */
export function yearRoutes(r: Router, h: Handler, deps: YearRouteDeps) {
  const { db, today, timeZone, now } = deps;

  r.get("/year/journey", h(async (req, res) => {
    const force = req.query.force === "1";
    res.json(await journeyState(db, today(), timeZone(), { force }));
  }));

  r.post("/year/snooze", h(async (req, res) => {
    const b = z.object({ year: z.number().int().min(2020).max(2100), kind: z.enum(["later", "skip"]) }).parse(req.body);
    res.json({ review: await snoozeJourney(db, b.year, b.kind, today()) });
  }));

  // Magnus's breakdown of one goal. The app has its own built-in breakdown and never waits on this.
  r.post("/year/breakdown", h(async (req, res) => {
    const b = z.object({ pillar: Pillar, title: z.string().trim().min(1).max(200), why: line.nullish(), measure: line.nullish(), year: z.number().int(), fromGoalId: z.string().uuid().nullish() }).parse(req.body);
    if (!deps.coach) { res.json({ breakdown: null }); return; }
    try { await deps.limit(); } catch { res.json({ breakdown: null }); return; }
    const note = (await listProfile(db)).find((n) => n.topic === b.pillar);
    const context = [note?.now_text, note?.matters].filter((s): s is string => !!s?.trim()).map((s) => s.slice(0, 400));
    const past = b.fromGoalId ? await goalHistory(db, b.fromGoalId, today()) : null;
    try {
      const { fromGoalId: _from, ...goal } = b;
      const out = await deps.coach.breakdown({ ...goal, context, history: past ? describeHistory(past) : undefined });
      await recordUsage(db, "new_year", out.model, out.usage, today());
      res.json({ breakdown: out.breakdown });
    } catch (e) {
      console.error("year breakdown failed", e);
      res.json({ breakdown: null });
    }
  }));

  // Pictures picked for a goal: Magnus's searches when the app has them, else the goal's own words.
  r.post("/year/pictures", h(async (req, res) => {
    const b = z.object({ pillar: Pillar, title: z.string().trim().min(1).max(200), queries: z.array(z.string().max(60)).max(3).nullish() }).parse(req.body);
    const queries = [...(b.queries ?? []).filter((q) => q.trim()), ...fallbackQueries(b.title, b.pillar)];
    res.json({ pictures: await (deps.pictures ?? ((q) => stockPictures(q)))(queries) });
  }));

  r.post("/year/finish", h(async (req, res) => {
    const b = z.object({
      finishKey: z.string().min(8).max(80),
      year: z.number().int().min(2020).max(2100),
      word: z.string().max(40).nullish(),
      northStar: line.nullish(),
      lookBack: z.object({ rating: z.number().min(1).max(10).nullish(), wins: list.optional(), lessons: list.optional(), leave: list.optional(), proud: line.nullish() }).optional(),
      letter: z.string().max(4000).nullish(),
      closeGoals: z.array(z.object({ id: z.string().uuid(), status: z.enum(["done", "dropped"]) })).max(40).optional(),
      goals: z.array(GoalBody).max(8),
    }).parse(req.body);
    res.json(await finishJourney(db, b, { today: today(), timeZone: timeZone(), now: now() }));
  }));
}
