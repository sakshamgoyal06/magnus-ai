import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { PhotoStore } from "../domain/boardPhotos.js";
import { book, BookError, getTrip, hideTrip, saveTrip, shelf, sundayOf, unhideTrip } from "../domain/weekBook.js";
import { addDays } from "../domain/time.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Not a date");
const TripBody = z.object({ title: z.string().trim().min(1).max(80), from: ymd, to: ymd });

/** Your week and trip pages: what they wrote, given back. */
export function weekBookRoutes(r: Router, h: Handler, deps: { db: Db; photos: PhotoStore | null; tz: () => string; now: () => Date }) {
  const { db, photos } = deps;
  const w = (fn: (req: Request, res: Response) => Promise<unknown>) => h(async (req, res) => {
    try { await fn(req, res); } catch (e) {
      if (e instanceof BookError) { res.status(400).json({ error: e.message }); return; }
      throw e;
    }
  });
  const ctx = () => ({ tz: deps.tz(), now: deps.now(), photos });
  const gone = (res: Response) => res.status(404).json({ error: "Not found" });

  r.get("/journal/shelf", h(async (_req, res) => { res.json(await shelf(db, ctx())); }));
  /** Any day in the week will do. */
  r.get("/journal/week/:day", h(async (req, res) => {
    const to = sundayOf(ymd.parse(req.params.day));
    res.json(await book(db, addDays(to, -6), to, ctx()));
  }));

  r.get("/journal/trips/:id", h(async (req, res) => {
    const trip = await getTrip(db, String(req.params.id));
    if (!trip) { gone(res); return; }
    res.json({ trip, book: await book(db, trip.from, trip.to, ctx()) });
  }));
  r.post("/journal/trips", w(async (req, res) => { res.status(201).json(await saveTrip(db, TripBody.parse(req.body))); }));
  r.put("/journal/trips/:id", w(async (req, res) => { res.json(await saveTrip(db, { ...TripBody.parse(req.body), id: String(req.params.id) })); }));
  r.delete("/journal/trips/:id", h(async (req, res) => { res.json({ ok: await hideTrip(db, String(req.params.id)) }); }));
  r.post("/journal/trips/:id/restore", h(async (req, res) => {
    const t = await unhideTrip(db, String(req.params.id));
    if (!t) { gone(res); return; }
    res.json(t);
  }));
}
