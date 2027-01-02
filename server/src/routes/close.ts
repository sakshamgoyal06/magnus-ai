import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import { askEverything } from "../domain/ask.js";
import { onMyMind } from "../domain/mind.js";
import { closeSweep, weeklySweep } from "../domain/sweep.js";
import { closeDay, eveningNudge, getClosing, listClosings, setEveningNudge } from "../domain/closeDay.js";
import { askAbout, closingDay, dayFacts, openOn } from "../domain/dayReview.js";
import type { JournalDeps } from "../domain/journal.js";
import { addDays } from "../domain/time.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

export interface CloseRouteDeps { db: Db; today: () => string; timeZone: () => string; now: () => Date; journal: (req: Request) => JournalDeps; allowAi: () => Promise<boolean> }

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const five = z.number().int().min(-2).max(2).nullish();

/** Close the day (the evening wind-down) and its nudge. The weekly close: Ask (search over everything), the "On my mind" view and the Sunday sweep. */
export function closeRoutes(r: Router, h: Handler, { db, today, timeZone, now, journal, allowAi }: CloseRouteDeps) {
  /** Today, or yesterday until 4 in the morning. Only those two can be closed. */
  const dayOf = (asked?: string) => {
    const day = closingDay(now(), timeZone());
    return asked && (asked === today() || asked === addDays(today(), -1)) ? asked : day;
  };

  r.get("/day/review", h(async (req, res) => {
    const q = z.object({ day: ymd.optional() }).parse(req.query);
    const day = dayOf(q.day);
    const facts = await dayFacts(db, day, timeZone());
    res.json({ facts, ask: askAbout(facts), closed: await getClosing(db, day), open: await openOn(db, day, timeZone()) });
  }));

  r.post("/day/close", h(async (req, res) => {
    const b = z.object({
      clientId: z.string().min(8).max(100), day: ymd.optional(), kind: z.enum(["voice", "text"]).default("text"),
      text: z.string().max(50_000).nullish(), mood: five, energy: five, calendar: z.array(z.string().max(200)).max(20).optional(),
    }).parse(req.body);
    res.json(await closeDay({ ...journal(req), allowAi }, { ...b, day: dayOf(b.day) }));
  }));

  r.get("/day/closings", h(async (_req, res) => { res.json({ closings: await listClosings(db) }); }));

  r.get("/day/nudge", h(async (_req, res) => { res.json(await eveningNudge(db)); }));
  r.put("/day/nudge", h(async (req, res) => {
    const b = z.object({ on: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).parse(req.body);
    res.json(await setEveningNudge(db, b));
  }));

  r.get("/ask", h(async (req, res) => {
    const q = z.object({ q: z.string().trim().min(1).max(200) }).parse(req.query);
    res.json(await askEverything(db, q.q));
  }));

  r.get("/mind", h(async (_req, res) => {
    res.json(await onMyMind(db, { today: today(), timeZone: timeZone(), now: now() }));
  }));

  r.get("/sweep", h(async (_req, res) => {
    res.json(await weeklySweep(db, { today: today(), timeZone: timeZone(), now: now() }));
  }));

  r.post("/sweep/close", h(async (req, res) => {
    const b = z.object({ mindClear: z.number().int().min(1).max(5), note: z.string().max(2000).nullish() }).parse(req.body);
    res.json(await closeSweep(db, today(), b));
  }));
}
