import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import { WEEKDAYS } from "../domain/comebacks.js";
import { PARTS, PRIORITIES } from "../domain/rhythm.js";
import {
  applySuggestions, createRoutine, letSlip, markRoutine, rhythm, setDayTimes, stopRoutine, todayRhythm, updateRoutine,
} from "../domain/routines.js";
import { PILLARS } from "../domain/types.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

const Clock = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/);
const Fields = z.object({
  title: z.string().trim().min(1).max(200),
  kind: z.enum(["routine", "block"]),
  pillar: z.enum(PILLARS).nullable(),
  part: z.enum(PARTS),
  at: Clock.nullable(),
  days: z.array(z.enum(WEEKDAYS)).min(1).max(7),
  timesPerWeek: z.number().int().min(1).max(7),
  minutes: z.number().int().min(1).max(1080),
  priority: z.enum(PRIORITIES),
  remind: z.boolean(),
  goalId: z.string().uuid().nullable(),
}).partial();
const Calendar = z.array(z.object({ title: z.string().max(300), start: z.string(), end: z.string().nullish(), allDay: z.boolean().nullish() })).max(100);

/** Routines, the shape of the week and whether it fits, and today with the phone's calendar counted in. */
export function rhythmRoutes(r: Router, h: Handler, { db, tz, now }: { db: Db; tz: () => string; now: () => Date }) {
  const ctx = () => ({ tz: tz(), now: now() });
  const week = async (res: Response, extra: object = {}, status = 200) => { res.status(status).json({ ...(await rhythm(db, ctx())), ...extra }); };
  const gone = (res: Response) => { res.status(404).json({ error: "Not found" }); };

  r.get("/rhythm", h(async (_req, res) => week(res)));

  r.put("/rhythm/day", h(async (req, res) => {
    const b = z.object({ wake: Clock, shutdown: Clock }).partial().parse(req.body);
    await setDayTimes(db, { wake: b.wake?.padStart(5, "0"), shutdown: b.shutdown?.padStart(5, "0") });
    await week(res);
  }));

  // Take the check's own suggestions, by id. One that no longer applies is skipped.
  r.post("/rhythm/apply", h(async (req, res) => {
    const b = z.object({ ids: z.array(z.string().max(1000)).min(1).max(20) }).parse(req.body);
    const { applied } = await applySuggestions(db, b.ids, ctx());
    await week(res, { applied });
  }));

  r.post("/rhythm/today", h(async (req, res) => {
    const b = z.object({ calendar: Calendar.nullish() }).parse(req.body ?? {});
    res.json(await todayRhythm(db, ctx(), b.calendar ?? []));
  }));

  r.post("/rhythm/slip", h(async (req, res) => {
    const b = z.object({ things: z.array(z.object({ kind: z.enum(["routine", "item"]), id: z.string().uuid() })).min(1).max(20) }).parse(req.body);
    res.json(await letSlip(db, b.things, ctx()));
  }));

  r.post("/routines", h(async (req, res) => {
    const b = Fields.extend({ title: z.string().trim().min(1).max(200) }).parse(req.body);
    const made = await createRoutine(db, { ...b, source: "app" }, ctx());
    await week(res, { routine: made }, 201);
  }));

  r.patch("/routines/:id", h(async (req, res) => {
    const b = Fields.parse(req.body);
    const saved = await updateRoutine(db, String(req.params.id), b, ctx());
    if (!saved) return gone(res);
    await week(res, { routine: saved });
  }));

  r.delete("/routines/:id", h(async (req, res) => {
    const stopped = await stopRoutine(db, String(req.params.id));
    if (!stopped) return gone(res);
    await week(res, { routine: stopped });
  }));

  r.post("/routines/:id/log", h(async (req, res) => {
    const b = z.object({ state: z.enum(["done", "skipped"]).nullable() }).parse(req.body);
    const marked = await markRoutine(db, String(req.params.id), b.state, ctx());
    if (!marked) return gone(res);
    await week(res);
  }));
}
