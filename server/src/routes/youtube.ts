import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import { listItems } from "../domain/items.js";
import { joyPicks, MOODS, partOfDay } from "../domain/joy.js";
import { activeMode } from "../domain/modes.js";
import type { Google } from "../google/google.js";
import { makeMoodMix, pullPlaylist, youtubeStatus } from "../google/youtube.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

export interface YoutubeRouteDeps {
  db: Db;
  /** Throws a 409 when Google isn't set up. */
  google: () => Google;
  /** Null when Google isn't set up. */
  googleFor: () => Google | null;
  today: () => string;
  now: () => Date;
  /** The signed-in user's time zone. */
  tz: () => string;
}

/** YouTube / YT Music and the "Something for the tank" picks. Item add/remove and sync live in app.ts. */
export function youtubeRoutes(r: Router, h: Handler, d: YoutubeRouteDeps) {
  r.get("/youtube", h(async (_req, res) => { res.json(await youtubeStatus(d.googleFor())); }));

  r.post("/youtube/pull", h(async (req, res) => {
    const b = z.object({ list: z.enum(["watch", "songs"]) }).parse(req.body);
    res.json({ imported: await pullPlaylist(d.db, d.google(), b.list) });
  }));

  r.post("/youtube/mix", h(async (req, res) => {
    const b = z.object({
      mood: z.enum(MOODS), minutes: z.number().int().positive().max(300).optional(), title: z.string().max(100).optional(),
    }).parse(req.body);
    res.json(await makeMoodMix(d.db, d.google(), b, d.today()));
  }));

  r.post("/joy/picks", h(async (req, res) => {
    const b = z.object({
      minutesFree: z.number().int().nonnegative().nullable().default(null),
      mood: z.enum(MOODS).nullish(),
      company: z.enum(["alone", "with_people"]).nullish(),
      lists: z.array(z.enum(["watch", "songs"])).min(1).default(["watch", "songs"]),
      skip: z.array(z.string()).default([]),
    }).parse(req.body ?? {});
    const day = d.today();
    const [log] = await d.db.query<{ day_mode: string | null }>(`select day_mode from day_log where day = $1`, [day]);
    const mode = (await activeMode(d.db, day))?.kind ?? null;
    const energy = log?.day_mode === "recover" ? "low" : log?.day_mode === "push" ? "high" : "medium";
    const now = d.now();
    const context = { mode, energy, mood: b.mood ?? null, partOfDay: partOfDay(now, d.tz()) } as const;
    const items = (await Promise.all(b.lists.map((list) => listItems(d.db, { list, limit: 2000 })))).flat();
    const picks = joyPicks(items, {
      ...context, minutesFree: b.minutesFree, company: b.company ?? null, lists: b.lists, skip: b.skip,
    }, now);
    res.json({ picks, context });
  }));
}
