import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { PlanSayer } from "../ai/planSay.js";
import type { Db } from "../db/db.js";
import { PlanMovedOn, changePlan, planView, undoPlan, type PlanChange } from "../domain/planner.js";
import { addDays, localDate } from "../domain/time.js";
import { Fit } from "../domain/types.js";
import { recordUsage } from "../domain/usage.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d));
const Clock = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/);
const Key = z.string().regex(/^(item|routine):[0-9a-f-]{36}$/);
const Minutes = z.number().int().min(5).max(720);
const Calendar = z.array(z.object({ title: z.string().max(300), start: z.string(), end: z.string().nullish(), allDay: z.boolean().nullish(), location: z.string().max(300).nullish() })).max(100).nullish();
const Change = z.discriminatedUnion("op", [
  z.object({ op: z.literal("move"), key: Key, at: Clock }),
  z.object({ op: z.literal("length"), key: Key, minutes: Minutes }),
  z.object({ op: z.literal("day"), key: Key, to: Day.nullable() }),
  z.object({ op: z.literal("new"), title: z.string().trim().min(1).max(200), at: Clock.nullish(), minutes: Minutes.nullish() }),
  z.object({ op: z.literal("reorder") }), z.object({ op: z.literal("fit") }), z.object({ op: z.literal("lock") }),
]);
const Undo = z.object({
  plan: z.object({ v: z.literal(1), slots: z.array(z.object({ key: z.string().max(60), from: z.number(), minutes: z.number(), pinned: z.boolean() })).max(200) }).nullable(),
  approvedAt: z.string().nullable(),
  items: z.array(z.object({ id: z.string().uuid(), dueDate: Day.nullable(), remindAt: z.string().nullable(), fit: Fit.nullable() })).max(100),
  routines: z.array(z.string().uuid()).max(100), created: z.array(z.string().uuid()).max(50),
  after: z.string().max(100),
});

/** A day on the clock: read it, change it by hand or in words, lock it in, take a change back. */
export function planRoutes(r: Router, h: Handler, { db, tz, now, sayer, limit }: { db: Db; tz: () => string; now: () => Date; sayer: PlanSayer | null; limit: () => Promise<void> }) {
  const ctx = () => ({ tz: tz(), now: now() });
  const dayOf = (req: Request) => Day.parse(String(req.params.day));
  const calendar = (req: Request) => z.object({ calendar: Calendar }).parse(req.body ?? {}).calendar ?? [];
  /** What's behind us can be looked at, not planned. */
  const open = (req: Request, res: Response): string | null => {
    const day = dayOf(req);
    if (day >= localDate(now(), tz())) return day;
    res.status(400).json({ error: "That day is over." });
    return null;
  };

  // POST, because the phone's calendar comes with it. It changes nothing.
  r.post("/plan/:day", h(async (req, res) => { res.json(await planView(db, dayOf(req), ctx(), calendar(req))); }));

  r.post("/plan/:day/change", h(async (req, res) => {
    const day = open(req, res);
    if (!day) return;
    const { changes } = z.object({ changes: z.array(Change).min(1).max(30) }).parse(req.body);
    res.json(await changePlan(db, day, changes, ctx(), calendar(req)));
  }));

  r.post("/plan/:day/undo", h(async (req, res) => {
    const day = open(req, res);
    if (!day) return;
    const { undo } = z.object({ undo: Undo }).parse(req.body);
    try { res.json({ view: await undoPlan(db, day, undo, ctx(), calendar(req)) }); }
    catch (e) { if (!(e instanceof PlanMovedOn)) throw e; res.status(409).json({ error: e.message }); }
  }));

  r.post("/plan/:day/say", h(async (req, res) => {
    const day = open(req, res);
    if (!day) return;
    const { text } = z.object({ text: z.string().trim().min(1).max(1000) }).parse(req.body);
    if (!sayer) { res.status(503).json({ error: "Magnus can't read this right now. Hold a thing to move it instead." }); return; }
    await limit();
    const events = calendar(req);
    const view = await planView(db, day, ctx(), events);
    const things = [...view.rows.filter((x) => x.key).map((x) => ({ key: x.key!, title: x.title, at: x.from as string | null, minutes: x.minutes })), ...view.out.map((x) => ({ key: x.key, title: x.title, at: null, minutes: x.minutes }))];
    const today = localDate(now(), tz());
    const long = (d: string) => `${new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${d}T00:00:00Z`))} (${d})`;
    const said = await sayer.read({
      text, day: long(day), today: long(today), things: things.map((t, i) => ({ ref: i + 1, title: t.title, at: t.at, minutes: t.minutes })),
      fixed: view.rows.filter((x) => !x.key).map((x) => ({ title: x.title, from: x.from, to: x.to })),
    });
    await recordUsage(db, "plan_say", said.model, said.usage, today);
    const last = addDays(today, 366);
    const changes = (said.out?.changes ?? []).flatMap((c): PlanChange[] => {
      if (!("ref" in c)) return [c];
      const { ref, ...rest } = c;
      // A date behind them or years away is a misread, not a wish.
      if (rest.op === "day" && rest.to && (rest.to < today || rest.to > last)) return [];
      return [{ ...rest, key: things[ref - 1]!.key } as PlanChange];
    });
    if (!changes.length) { res.json({ view, undo: null, did: null, note: said.out?.note ?? "I didn't catch what to change. Try “gym at 8” or “photos on Sunday”." }); return; }
    res.json({ ...(await changePlan(db, day, changes, ctx(), events)), note: said.out?.note ?? null });
  }));
}
