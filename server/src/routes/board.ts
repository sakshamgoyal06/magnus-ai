import type { NextFunction, Request, Response, Router } from "express";
import multer from "multer";
import { z } from "zod";
import { BUILT_IN_OBSTACLES, BUILT_IN_PLANS, type BoardCoach } from "../ai/board.js";
import type { Db } from "../db/db.js";
import {
  addCard, answerOverdue, answerToday, BoardError, boardReady, cameTrue, deleteCard, getBoard, getCard, replacePicture,
  todayCard, undoCameTrue, updateCard, type Picture,
} from "../domain/board.js";
import type { PhotoStore } from "../domain/boardPhotos.js";
import { listProfile } from "../domain/profile.js";
import { recordUsage } from "../domain/usage.js";
import { Pillar } from "../domain/types.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

export interface BoardRouteDeps {
  db: Db;
  photos: PhotoStore | null;
  coach: BoardCoach | null;
  today: () => string;
  userId: () => string;
  /** 429 when this user or LifeOS is at today's AI limit. */
  limit: () => Promise<void>;
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const words = z.string().max(300).nullish();
const WoopBody = z.object({ obstacle: words, plan: words, obstacleWords: words, planWords: words });

const picture = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } }).single("image");
/** The picture upload, with a too-big file answered as 413 instead of a server error. */
const withPicture = (req: Request, res: Response, next: NextFunction) =>
  picture(req, res, (e?: unknown) => {
    if (e instanceof multer.MulterError) { res.status(413).json({ error: "That picture is too big. Try another one." }); return; }
    next(e);
  });

function pictureOf(req: Request): Picture | null {
  const f = req.file;
  if (!f) return null;
  if (!/^image\/(jpeg|png|webp)$/.test(f.mimetype)) throw new BoardError("Pictures only: JPEG, PNG or WebP", 415);
  return { data: f.buffer, mimeType: f.mimetype };
}

/** Multipart fields arrive as strings: "" means not given. */
const field = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : undefined);

/**
 * The Board: pictures on goals with an obstacle and an if-then plan, one card a day on Today, and
 * Came true. All new routes, so apps from before the Board never see any of it.
 */
export function boardRoutes(r: Router, h: Handler, deps: BoardRouteDeps) {
  const { db, photos, today } = deps;

  // Answer before anything else if board.sql hasn't been run yet, or with a BoardError's own status.
  let ready = false; // once it's there it stays there, so ask until the first yes
  const b = (fn: (req: Request, res: Response) => Promise<unknown>) => h(async (req, res) => {
    if (!ready && !(ready = await boardReady(db))) { res.status(503).json({ error: "The Board isn't set up on the server yet" }); return; }
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof BoardError) { res.status(e.status).json({ error: e.message, ...e.extra }); return; }
      throw e;
    }
  });

  r.get("/board", b(async (_req, res) => { res.json(await getBoard(db, photos, today())); }));

  r.get("/board/today", b(async (_req, res) => { res.json({ card: await todayCard(db, photos, today()) }); }));

  r.get("/board/cards/:id", b(async (req, res) => { res.json(await getCard(db, photos, String(req.params.id), today())); }));

  // A new card: the picture (multipart "image") plus the goal or dream, and the two answers if given.
  r.post("/board/cards", withPicture, b(async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const woopRaw = field(body.woop);
    const input = z.object({
      clientId: z.string().min(8).max(100),
      goalId: z.string().uuid().optional(),
      pillar: Pillar.optional(),
      title: z.string().min(1).max(200).optional(),
      placement: z.enum(["board", "later"]).optional(),
      swapOutId: z.string().uuid().optional(),
      woop: WoopBody.optional(),
    }).parse({
      clientId: field(body.clientId), goalId: field(body.goalId), pillar: field(body.pillar), title: field(body.title),
      placement: field(body.placement), swapOutId: field(body.swapOutId), woop: woopRaw ? JSON.parse(woopRaw) : undefined,
    });
    const card = await addCard(db, photos, deps.userId(), input, pictureOf(req), today());
    res.status(201).json(card);
  }));

  r.patch("/board/cards/:id", b(async (req, res) => {
    const p = z.object({
      title: z.string().min(1).max(200).optional(),
      goalId: z.string().uuid().nullable().optional(),
      pillar: Pillar.optional(),
      woop: WoopBody.optional(),
      state: z.enum(["board", "later"]).optional(),
      swapOutId: z.string().uuid().nullish(),
    }).parse(req.body ?? {});
    res.json(await updateCard(db, photos, String(req.params.id), p, today()));
  }));

  r.post("/board/cards/:id/picture", withPicture, b(async (req, res) => {
    const pic = pictureOf(req);
    if (!pic) throw new BoardError("No picture in the request");
    res.json(await replacePicture(db, photos, deps.userId(), String(req.params.id), pic, today()));
  }));

  r.delete("/board/cards/:id", b(async (req, res) => {
    await deleteCard(db, photos, String(req.params.id));
    res.json({ ok: true });
  }));

  r.post("/board/cards/:id/came-true", b(async (req, res) => {
    const p = z.object({ kind: z.enum(["came_true", "close_enough"]).default("came_true") }).parse(req.body ?? {});
    res.json(await cameTrue(db, photos, String(req.params.id), p.kind, today()));
  }));

  r.post("/board/cards/:id/undo-came-true", b(async (req, res) => {
    res.json(await undoCameTrue(db, photos, String(req.params.id), today()));
  }));

  r.post("/board/cards/:id/today", b(async (req, res) => {
    const p = z.object({ action: z.enum(["did", "not_today"]), step: z.string().max(300).nullish() }).parse(req.body ?? {});
    res.json(await answerToday(db, photos, String(req.params.id), p, today()));
  }));

  r.post("/board/cards/:id/overdue", b(async (req, res) => {
    const p = z.discriminatedUnion("action", [
      z.object({ action: z.literal("push"), dueDate: date }),
      z.object({ action: z.literal("change_plan") }),
      z.object({ action: z.literal("let_go"), note: z.string().max(500).nullish() }),
      z.object({ action: z.literal("not_now") }),
    ]).parse(req.body ?? {});
    res.json(await answerOverdue(db, photos, String(req.params.id), p, today()));
  }));

  // Tap options for the two questions. Haiku writes them; the built-in three come back when it
  // can't (no key, at the day's limit, an error). The app also falls back on its own after 4 s.
  r.post("/board/suggest", b(async (req, res) => {
    const p = z.object({
      stage: z.enum(["obstacles", "plans"]),
      goalId: z.string().uuid().nullish(),
      pillar: Pillar,
      title: z.string().min(1).max(200),
      obstacle: z.string().max(300).nullish(),
    }).parse(req.body ?? {});
    const builtIn = p.stage === "obstacles" ? BUILT_IN_OBSTACLES : BUILT_IN_PLANS;
    if (!deps.coach) { res.json({ chips: builtIn, builtIn: true }); return; }
    try { await deps.limit(); } catch { res.json({ chips: builtIn, builtIn: true }); return; }
    const [goal] = p.goalId
      ? await db.query<{ why: string | null; measure: string | null; due_date: string | null }>(
          `select why, measure, due_date::text from goals where id = $1`, [p.goalId])
      : [];
    const note = (await listProfile(db)).find((n) => n.topic === p.pillar);
    const context = [note?.now_text, note?.matters].filter((s): s is string => !!s?.trim()).map((s) => s.slice(0, 400));
    try {
      const out = await deps.coach.suggest({ stage: p.stage, pillar: p.pillar, title: p.title, goal: goal ?? null, obstacle: p.obstacle, context });
      await recordUsage(db, "board", out.model, out.usage, today());
      res.json(out.chips ? { chips: out.chips, builtIn: false } : { chips: builtIn, builtIn: true });
    } catch (e) {
      console.error("board suggest failed", e);
      res.json({ chips: builtIn, builtIn: true });
    }
  }));
}
