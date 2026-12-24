import type { NextFunction, Request, Response, Router } from "express";
import multer from "multer";
import { z } from "zod";
import type { Db } from "../db/db.js";
import { BoardError } from "../domain/board.js";
import type { PhotoStore } from "../domain/boardPhotos.js";
import { addItemPhoto, removeItemPhoto } from "../domain/itemPhotos.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

const single = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } }).single("image");
const withPhoto = (req: Request, res: Response, next: NextFunction) =>
  single(req, res, (e?: unknown) => {
    if (e instanceof multer.MulterError) { res.status(413).json({ error: "That photo is too big. Try another one." }); return; }
    next(e);
  });

/** Photos on an item: add one, remove one. Both answer with the item and its fresh photo links. */
export function itemPhotoRoutes(r: Router, h: Handler, deps: { db: Db; photos: PhotoStore | null; userId: () => string }) {
  const { db, photos } = deps;
  const p = (fn: (req: Request, res: Response) => Promise<unknown>) => h(async (req, res) => {
    try { await fn(req, res); } catch (e) {
      if (e instanceof BoardError) { res.status(e.status).json({ error: e.message }); return; }
      throw e;
    }
  });
  const itemId = (req: Request) => z.string().uuid().parse(req.params.id);

  r.post("/items/:id/photos", withPhoto, p(async (req, res) => {
    const { clientId } = z.object({ clientId: z.string().regex(/^[\w-]{8,100}$/) }).parse(req.body);
    const f = req.file;
    if (!f) throw new BoardError("No photo in the request");
    if (!/^image\/(jpeg|png|webp)$/.test(f.mimetype)) throw new BoardError("Photos only: JPEG, PNG or WebP", 415);
    res.status(201).json(await addItemPhoto(db, photos, deps.userId(), itemId(req), clientId, { data: f.buffer, mimeType: f.mimetype }));
  }));

  r.delete("/items/:id/photos", p(async (req, res) => {
    const { path } = z.object({ path: z.string().min(1).max(500) }).parse(req.query);
    res.json(await removeItemPhoto(db, photos, itemId(req), path));
  }));
}
