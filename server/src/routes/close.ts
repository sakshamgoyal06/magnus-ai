import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import { askEverything } from "../domain/ask.js";
import { onMyMind } from "../domain/mind.js";
import { closeSweep, weeklySweep } from "../domain/sweep.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

export interface CloseRouteDeps { db: Db; today: () => string; timeZone: () => string; now: () => Date }

/** The weekly close: Ask (search over everything), the "On my mind" view and the Sunday sweep. */
export function closeRoutes(r: Router, h: Handler, { db, today, timeZone, now }: CloseRouteDeps) {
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
