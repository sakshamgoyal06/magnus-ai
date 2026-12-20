import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import {
  actOnPing, bringUpWith, comebacksReady, buildBrief, comebackStats, describeRepeat, listComebacks, PING_ACTIONS, recurringFor, REPEAT_EVERY,
  setRepeat, stopRepeat, upcomingPings, WEEKDAYS, type Repeat,
} from "../domain/comebacks.js";
import { getItem } from "../domain/items.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

export interface ComebackRouteDeps { db: Db; today: () => string; tz: () => string; now: () => Date }

const RepeatBody = z.object({
  every: z.enum(REPEAT_EVERY),
  on: z.array(z.enum(WEEKDAYS)).max(7).nullish(),
  day_of_month: z.number().int().min(1).max(31).nullish(),
  time: z.string().regex(/^\d{1,2}:\d{2}$/).nullish(),
});

/** Comebacks: repeats, "next time I see…", the day's planned pings and the morning brief. */
export function comebackRoutes(r: Router, h: Handler, { db, today, tz, now }: ComebackRouteDeps) {
  // What the phone should schedule: today's and tomorrow's pings still to ring, and today's brief.
  r.get("/pings", h(async (req, res) => {
    if (!(await comebacksReady(db))) { res.json({ pings: [], brief: null, serverTime: now().toISOString() }); return; }
    const q = z.object({ days: z.coerce.number().int().min(1).max(3).default(2) }).parse(req.query);
    const out = await upcomingPings(db, today(), tz(), now(), q.days);
    res.json({ ...out, serverTime: now().toISOString() });
  }));

  r.post("/pings/:id/act", h(async (req, res) => {
    const b = z.object({ action: z.enum(PING_ACTIONS) }).parse(req.body);
    const ping = await actOnPing(db, String(req.params.id), b.action, now());
    if (!ping) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ ping });
  }));

  r.get("/brief", h(async (_req, res) => { res.json({ brief: await buildBrief(db, today(), tz()) }); }));

  r.get("/comebacks", h(async (_req, res) => {
    const rows = await listComebacks(db);
    res.json({
      comebacks: rows.map((c) => ({ ...c, describe: c.kind === "recurring" ? describeRepeat(c.rule as unknown as Repeat) : c.person ? `Next time with ${c.person}` : null })),
      stats: await comebackStats(db, today()),
    });
  }));

  // Repeats on one item: read, set or change, stop.
  r.get("/items/:id/repeat", h(async (req, res) => {
    const c = await recurringFor(db, String(req.params.id));
    res.json({ repeat: c ? { ...(c.rule as unknown as Repeat), describe: describeRepeat(c.rule as unknown as Repeat), next_at: c.next_at } : null });
  }));

  r.put("/items/:id/repeat", h(async (req, res) => {
    const b = RepeatBody.parse(req.body);
    const out = await setRepeat(db, String(req.params.id), { ...b, on: b.on ?? null, time: b.time ?? undefined, day_of_month: b.day_of_month ?? null }, tz(), now());
    if (!out) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ item: out.item, repeat: { ...out.rule, describe: describeRepeat(out.rule), next_at: out.comeback.next_at } });
  }));

  r.delete("/items/:id/repeat", h(async (req, res) => {
    const stopped = await stopRepeat(db, String(req.params.id));
    res.json({ stopped, item: await getItem(db, String(req.params.id)) });
  }));

  // "Next time I see Maa": tie an existing item to a person.
  r.post("/items/:id/bring-up", h(async (req, res) => {
    const b = z.object({ person: z.string().min(1).max(80) }).parse(req.body);
    if (!(await getItem(db, String(req.params.id)))) { res.status(404).json({ error: "Not found" }); return; }
    const out = await bringUpWith(db, String(req.params.id), b.person);
    res.status(201).json({ comeback: out.comeback, person: out.person });
  }));

  r.delete("/comebacks/:id", h(async (req, res) => {
    const rows = await db.query(`update comebacks set status = 'stopped', updated_at = now() where id = $1 and status = 'active' returning id`, [String(req.params.id)]);
    res.json({ stopped: rows.length > 0 });
  }));
}
