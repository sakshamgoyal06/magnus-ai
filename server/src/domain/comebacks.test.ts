import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainAction, BrainInput, BrainOutput, SaveItem } from "../ai/brain.js";
import { parseToolCall } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { processCapture, undoCapture } from "./captures.js";
import {
  actOnPing, bringUpWith, buildBrief, comebackStats, describeRepeat, nextOccurrence, nightlySweep, normalizeRepeat, planDay,
  recurringFor, setRepeat, upcomingPings, zonedInstant, type Repeat,
} from "./comebacks.js";
import { chatContext, describeContext } from "./chatContext.js";
import { changeStatus, createItem, getItem } from "./items.js";
import { buildToday } from "./today.js";
import { createPerson, tagPerson } from "./people.js";

const TZ = "Asia/Kolkata";
let db: Db;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

const blank: SaveItem = {
  type: "reminder", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null,
  event_start: null, event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null,
  url: null, goal_id: null, fit: null, progress: null,
};
class FakeBrain implements Brain {
  constructor(private actions: BrainAction[]) {}
  async process(_i: BrainInput): Promise<BrainOutput> { return { actions: this.actions, reply: null, invalid: 0, model: "claude-haiku-5-5" }; }
}

describe("repeat rules", () => {
  // Sat 19 Dec 2026, 10:00 IST
  const sat10 = new Date("2026-12-19T04:30:00Z");

  it("turns local day and time into the right instant", () => {
    expect(zonedInstant("2026-12-20", "08:00", TZ).toISOString()).toBe("2026-12-20T02:30:00.000Z");
    expect(zonedInstant("2026-07-01", "08:00", "Europe/London").toISOString()).toBe("2026-07-01T07:00:00.000Z");
  });

  it("finds the next time for each kind of repeat", () => {
    const at = (r: Repeat) => nextOccurrence(r, sat10, TZ).toISOString();
    expect(at({ every: "day", time: "08:00" })).toBe("2026-12-20T02:30:00.000Z"); // tomorrow, 8 already went by
    expect(at({ every: "day", time: "21:00" })).toBe("2026-12-19T15:30:00.000Z"); // later today
    expect(at({ every: "weekday", time: "09:00" })).toBe("2026-12-21T03:30:00.000Z"); // Monday
    expect(at({ every: "weekend", time: "11:00" })).toBe("2026-12-19T05:30:00.000Z");
    expect(at({ every: "week", on: ["thu"], time: "19:00" })).toBe("2026-12-24T13:30:00.000Z");
    expect(at({ every: "month", day_of_month: 31, time: "10:00" })).toBe("2026-12-31T04:30:00.000Z");
    expect(nextOccurrence({ every: "month", day_of_month: 31, time: "10:00" }, new Date("2027-02-01T00:00:00Z"), TZ).toISOString())
      .toBe("2027-02-28T04:30:00.000Z");
  });

  it("fills gaps from the first reminder time and describes it in plain words", () => {
    const r = normalizeRepeat({ every: "week" }, new Date("2026-12-21T13:30:00Z"), TZ);
    expect(r).toEqual({ every: "week", on: ["mon"], time: "19:00" });
    expect(describeRepeat(r)).toBe("Mon at 19:00");
    expect(describeRepeat({ every: "day", time: "08:00" })).toBe("every day at 08:00");
  });
});

describe("recurring reminders", () => {
  const now = new Date("2026-12-19T04:30:00Z");

  it("comes back at its next time when done, instead of closing", async () => {
    const item = await createItem(db, { type: "reminder", title: "Meals", remindAt: "2026-12-19T02:30:00Z" });
    const r = await setRepeat(db, item.id, { every: "day", time: "08:00" }, TZ, now);
    expect(r!.item.remind_at).toBe("2026-12-20T02:30:00.000Z");
    // Done goes by the wall clock: pin it to the morning of the 20th so the next time is the 21st on any day.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T03:00:00Z"));
    const after = await changeStatus(db, item.id, { action: "done" }).finally(() => vi.useRealTimers());
    expect(after.status).toBe("active");
    expect(after.remind_at).toBe("2026-12-21T02:30:00.000Z");
    expect((await recurringFor(db, item.id))!.acted_count).toBe(1);
  });

  describe("done counts once a day", () => {
    const at = async <T>(iso: string, fn: () => Promise<T>) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(iso));
      try { return await fn(); } finally { vi.useRealTimers(); }
    };
    const daily = async () => {
      const item = await createItem(db, { type: "todo", title: "Stretch", remindAt: "2026-12-20T03:30:00Z" });
      await setRepeat(db, item.id, { every: "day", time: "09:00" }, TZ, now); // next: Sun 20 Dec 09:00
      return item.id;
    };
    const done = (id: string) => changeStatus(db, id, { action: "done" });

    it("a second and third Done the same day change nothing", async () => {
      const id = await daily();
      for (const t of ["04:00", "04:01", "15:00"]) {
        const after = await at(`2026-12-20T${t}:00Z`, () => done(id));
        expect(after.remind_at).toBe("2026-12-21T03:30:00.000Z");
        expect(after.status).toBe("active");
        expect(after.completed_at).toBe("2026-12-20T04:00:00.000Z");
      }
      expect((await recurringFor(db, id))!.acted_count).toBe(1);
      expect((await at("2026-12-21T04:00:00Z", () => done(id))).remind_at).toBe("2026-12-22T03:30:00.000Z");
    });

    it("done before its time today still comes back tomorrow", async () => {
      const id = await daily();
      expect((await at("2026-12-20T02:00:00Z", () => done(id))).remind_at).toBe("2026-12-21T03:30:00.000Z");
    });

    it("brings back a daily that was pushed days ahead", async () => {
      const id = await daily();
      await db.query(`update items set remind_at = '2026-12-26T03:30:00Z' where id = $1`, [id]);
      expect((await at("2026-12-20T05:00:00Z", () => done(id))).remind_at).toBe("2026-12-21T03:30:00.000Z");
    });

    it("a weekly done a day early skips that week", async () => {
      const item = await createItem(db, { type: "todo", title: "Bins", remindAt: "2026-12-21T03:30:00Z" });
      await setRepeat(db, item.id, { every: "week", on: ["mon"], time: "09:00" }, TZ, now);
      for (const t of ["05:00", "06:00"]) expect((await at(`2026-12-20T${t}:00Z`, () => done(item.id))).remind_at).toBe("2026-12-28T03:30:00.000Z");
    });

    it("reopen undoes today's Done, due day included", async () => {
      const id = await daily();
      await db.query(`update items set due_date = '2026-12-20' where id = $1`, [id]);
      const d = await at("2026-12-20T04:00:00Z", () => done(id));
      expect(d.due_date).toBe("2026-12-21");
      const back = await at("2026-12-20T04:05:00Z", () => changeStatus(db, id, { action: "reopen" }));
      expect(back).toMatchObject({ remind_at: "2026-12-20T03:30:00.000Z", completed_at: null, status: "active", due_date: "2026-12-20" });
      expect((await recurringFor(db, id))!.acted_count).toBe(0);
    });

    it("leaves Today's focus until its next time", async () => {
      const [g] = await db.query<{ id: string }>(`insert into goals (title, pillar, status) values ('Move more', 'health', 'focus') returning id`);
      const id = await daily();
      await db.query(`update items set goal_id = $2, pillar = 'health' where id = $1`, [id, g!.id]);
      const focus = async (day: string) => (await buildToday(db, day, TZ)).focusItems.map((i) => i.id);
      expect(await focus("2026-12-20")).toEqual([id]);
      await at("2026-12-20T04:00:00Z", () => done(id));
      expect(await focus("2026-12-20")).toEqual([]);
      expect(await focus("2026-12-21")).toEqual([id]);
    });
  });

  it("dropping it stops the repeat", async () => {
    const item = await createItem(db, { type: "reminder", title: "Meals", remindAt: "2026-12-20T02:30:00Z" });
    await setRepeat(db, item.id, { every: "day", time: "08:00" }, TZ, now);
    await changeStatus(db, item.id, { action: "drop" });
    expect(await recurringFor(db, item.id)).toBeNull();
    expect((await getItem(db, item.id))!.status).toBe("dropped");
  });

  it("the night sweep moves a repeat that went by untouched on to tomorrow", async () => {
    const item = await createItem(db, { type: "reminder", title: "Meals", remindAt: "2026-12-19T02:30:00Z" });
    await setRepeat(db, item.id, { every: "day", time: "08:00" }, TZ, new Date("2026-12-19T00:00:00Z"));
    const night = new Date("2026-12-19T17:00:00Z"); // 22:30 IST
    const out = await nightlySweep(db, "2026-12-19", TZ, night);
    expect(out.advanced).toBe(1);
    expect((await getItem(db, item.id))!.remind_at).toBe("2026-12-20T02:30:00.000Z");
  });

  it("a capture with repeat files one repeating reminder, and Undo takes it back", async () => {
    const action = parseToolCall("save_item", {
      ...blank, title: "Take the meals out", remind_at: "2026-12-20T08:00:00+05:30", repeat: { every: "day", on: null, day_of_month: null, time: "08:00" },
    });
    expect(action).not.toBeNull();
    const res = await processCapture(
      { db, brain: new FakeBrain([action!]), timeZone: TZ, now: () => now, transcriber: null, organize: true },
      { clientId: "repeat-capture-1", kind: "text", text: "remind me every morning to take the meals out" },
    );
    const card = res.cards[0] as { kind: string; item: { id: string; remind_at: string }; repeat?: string };
    expect(card.repeat).toBe("every day at 08:00");
    expect(card.item.remind_at).toBe("2026-12-20T02:30:00.000Z");
    await undoCapture(db, res.captureId, TZ, now);
    await nightlySweep(db, "2026-12-19", TZ, new Date("2026-12-20T17:00:00Z"));
    expect(await recurringFor(db, card.item.id)).toBeNull();
  });
});

describe("pings and the brief", () => {
  const day = "2026-12-21"; // a Monday
  const early = new Date("2026-12-20T17:00:00Z"); // the night before, 22:30 IST

  it("nudges before an event, carrying what to bring up with the person in it", async () => {
    const aman = await createPerson(db, { name: "Aman" });
    const dinner = await createItem(db, { type: "event", title: "Dinner with Aman", eventStart: "2026-12-21T14:30:00Z" });
    await tagPerson(db, dinner.id, aman.id, "with");
    const flat = await createItem(db, { type: "todo", title: "Ask about the flat" });
    await bringUpWith(db, flat.id, "Aman");
    const { pings } = await planDay(db, day, TZ, early);
    const nudge = pings.find((p) => p.kind === "before_event")!;
    expect(nudge.at).toBe("2026-12-21T13:30:00.000Z");
    expect(nudge.state).toBe("planned");
    expect(nudge.body).toContain("Bring up: Ask about the flat");
    expect(pings.find((p) => p.kind === "brief")!.at).toBe("2026-12-21T02:00:00.000Z"); // 07:30 IST
  });

  it("keeps to the budget: their own reminders ring, Magnus's nudges fold into the brief", async () => {
    for (let h = 0; h < 3; h++) await createItem(db, { type: "reminder", title: `Reminder ${h}`, remindAt: zonedInstant(day, `1${h}:00`, TZ).toISOString() });
    await createItem(db, { type: "event", title: "Gym", eventStart: zonedInstant(day, "18:00", TZ).toISOString() });
    await createItem(db, { type: "event", title: "Call with bank", eventStart: zonedInstant(day, "16:00", TZ).toISOString() });
    const { pings, asked, budget } = await planDay(db, day, TZ, early);
    expect(asked).toBe(3);
    expect(budget).toBe(4);
    const nudges = pings.filter((p) => p.kind === "before_event");
    expect(nudges.filter((p) => p.state === "planned").map((p) => p.title)).toEqual(["Call with bank"]);
    expect(nudges.filter((p) => p.state === "folded").map((p) => p.title)).toEqual(["Gym"]);
  });

  it("re-planning never doubles a ping and drops one that no longer applies", async () => {
    const gym = await createItem(db, { type: "event", title: "Gym", eventStart: zonedInstant(day, "18:00", TZ).toISOString() });
    await planDay(db, day, TZ, early);
    await planDay(db, day, TZ, early);
    let rows = await db.query<{ key: string }>(`select key from pings where day = $1`, [day]);
    expect(rows.map((r) => r.key).sort()).toEqual(["brief", `event:${gym.id}`]);
    await changeStatus(db, gym.id, { action: "drop" });
    await planDay(db, day, TZ, early);
    rows = await db.query<{ key: string }>(`select key from pings where day = $1`, [day]);
    expect(rows.map((r) => r.key)).toEqual(["brief"]);
  });

  it("the brief is capped, slipped things before Someday", async () => {
    await createItem(db, { type: "todo", title: "Learn pottery", someday: true, createdAt: "2026-10-01T00:00:00Z" });
    for (let h = 0; h < 4; h++) await createItem(db, { type: "event", title: `Meeting ${h}`, eventStart: zonedInstant(day, `1${h}:00`, TZ).toISOString() });
    for (let h = 0; h < 4; h++) await createItem(db, { type: "todo", title: `Todo ${h}`, dueDate: day });
    await createItem(db, { type: "todo", title: "Old one", dueDate: "2026-12-10" });
    const b = await buildBrief(db, day, TZ);
    expect(b.lines).toEqual(["10:00 Meeting 0", "11:00 Meeting 1", "Todo 0", "Todo 1", "1 slipped. Catch up takes a minute."]);
    expect(b.more).toBe(4);
    expect(b.title).toBe("Your day: 4 events, 4 to do");
  });

  it("on a light day the brief asks about one Someday item, the same one all day", async () => {
    await createItem(db, { type: "todo", title: "Learn pottery", someday: true, createdAt: "2026-10-01T00:00:00Z" });
    await createItem(db, { type: "todo", title: "Learn guitar", someday: true, createdAt: "2026-10-02T00:00:00Z" });
    const b = await buildBrief(db, day, TZ);
    expect(b.lines).toEqual(["Someday: still want “Learn pottery”?"]);
    expect((await buildBrief(db, day, TZ)).lines).toEqual(b.lines);
    expect((await buildBrief(db, "2026-12-22", TZ)).lines).toEqual(["Someday: still want “Learn guitar”?"]);
  });

  it("a person reminder nothing brought up gets one check after a week; Done closes it", async () => {
    const recipe = await createItem(db, { type: "todo", title: "Ask about the recipe" });
    await bringUpWith(db, recipe.id, "Maa");
    await db.query(`update comebacks set created_at = '2026-12-10T00:00:00Z'`);
    const { pings } = await upcomingPings(db, "2026-12-20", TZ, early, 2);
    const check = pings.find((p) => p.kind === "person")!;
    expect(check.title).toBe("For Maa: Ask about the recipe");
    await actOnPing(db, check.id, "done", new Date("2026-12-21T08:00:00Z"));
    await actOnPing(db, check.id, "done", new Date("2026-12-21T08:01:00Z"));
    await actOnPing(db, check.id, "opened", new Date("2026-12-21T08:02:00Z"));
    expect((await db.query<{ acted_count: number }>(`select acted_count from comebacks where kind = 'person'`))[0]!.acted_count).toBe(1);
    expect((await getItem(db, recipe.id))!.status).toBe("done");
    expect((await comebackStats(db, day)).actedRate).toBe(100);
  });

  it("Magnus hears about open bring-ups in chat", async () => {
    const recipe = await createItem(db, { type: "todo", title: "Ask about the recipe" });
    await bringUpWith(db, recipe.id, "Maa");
    const text = describeContext(await chatContext(db, { today: "2026-12-20", timeZone: TZ }));
    expect(text).toContain("- Maa: Ask about the recipe");
  });

  it("the night sweep marks untapped pings missed and plans tomorrow", async () => {
    await createItem(db, { type: "event", title: "Gym", eventStart: "2026-12-20T12:30:00Z" });
    await planDay(db, "2026-12-20", TZ, new Date("2026-12-19T18:00:00Z"));
    const out = await nightlySweep(db, "2026-12-20", TZ, early);
    expect(out.missed).toBe(1);
    expect((await db.query(`select 1 from pings where day = '2026-12-21' and key = 'brief'`)).length).toBe(1);
  });
});
