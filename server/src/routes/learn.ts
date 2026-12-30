import type { NextFunction, Request, Response, Router } from "express";
import multer from "multer";
import { z } from "zod";
import type { Db } from "../db/db.js";
import { BoardError } from "../domain/board.js";
import type { PhotoStore } from "../domain/boardPhotos.js";
import { answerLike } from "../domain/learn.js";
import { setPersonPhoto } from "../domain/peoplePhotos.js";
import { deleteTrip, getTrip, liveTrips, TripError, tripViews, updateTrip } from "../domain/trips.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

const single = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } }).single("image");
const withPhoto = (req: Request, res: Response, next: NextFunction) =>
  single(req, res, (e?: unknown) => {
    if (e instanceof multer.MulterError) { res.status(413).json({ error: "That photo is too big. Try another one." }); return; }
    next(e);
  });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Telling Magnus more: yes or no to a hint, a trip's details, and a photo for a person. */
export function learnRoutes(r: Router, h: Handler, deps: { db: Db; photos: PhotoStore | null; userId: () => string; today: () => string; tz: () => string }) {
  const { db, photos } = deps;
  const p = (fn: (req: Request, res: Response) => Promise<unknown>) => h(async (req, res) => {
    try { await fn(req, res); } catch (e) {
      if (e instanceof BoardError) { res.status(e.status).json({ error: e.message }); return; }
      if (e instanceof TripError) { res.status(400).json({ error: e.message }); return; }
      throw e;
    }
  });
  const id = (req: Request) => z.string().uuid().parse(req.params.id);
  const found = <T>(x: T | null): T => { if (!x) throw new BoardError("Not found", 404); return x; };

  r.post("/captures/:id/likes", p(async (req, res) => {
    const b = z.object({ personId: z.string().uuid(), text: z.string().min(1).max(80), answer: z.enum(["yes", "no"]).nullable() }).parse(req.body);
    res.json({ card: found(await answerLike(db, id(req), b)) });
  }));

  r.get("/trips", p(async (_req, res) => { res.json({ trips: await tripViews(db, await liveTrips(db, deps.today())) }); }));
  r.get("/trips/:id", p(async (req, res) => { res.json((await tripViews(db, [found(await getTrip(db, id(req)))]))[0]); }));
  r.patch("/trips/:id", p(async (req, res) => {
    const b = z.object({
      place: z.string().trim().min(1).max(80).optional(), startsOn: day.nullable().optional(), endsOn: day.nullable().optional(),
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional(), people: z.array(z.string().uuid()).max(30).optional(),
      addPerson: z.string().trim().min(1).max(80).optional(), note: z.string().max(2000).nullable().optional(),
    }).parse(req.body);
    res.json((await tripViews(db, [found(await updateTrip(db, id(req), b, deps.tz()))]))[0]);
  }));
  r.delete("/trips/:id", p(async (req, res) => { res.json({ ok: await deleteTrip(db, id(req)) }); }));

  r.post("/people/:id/photo", withPhoto, p(async (req, res) => {
    const f = req.file;
    if (!f) throw new BoardError("No photo in the request");
    if (!/^image\/(jpeg|png|webp)$/.test(f.mimetype)) throw new BoardError("Photos only: JPEG, PNG or WebP", 415);
    res.status(201).json(await setPersonPhoto(db, photos, deps.userId(), id(req), { data: f.buffer, mimeType: f.mimetype }));
  }));
  r.delete("/people/:id/photo", p(async (req, res) => { res.json(await setPersonPhoto(db, photos, deps.userId(), id(req), null)); }));
}
