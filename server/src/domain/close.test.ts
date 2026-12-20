import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainInput, BrainOutput } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { askEverything, describeRecall, looksLikeQuestion } from "./ask.js";
import { processCapture } from "./captures.js";
import { createItem } from "./items.js";
import { onMyMind, placeOnMind } from "./mind.js";
import { createPerson } from "./people.js";
import { closeSweep, weeklySweep } from "./sweep.js";
import type { Item } from "./types.js";

let db: Db;
const TZ = "Asia/Kolkata";
const NOW = new Date("2026-12-20T06:00:00Z"); // Sunday 11:30 in India
const TODAY = "2026-12-20";
const opts = { today: TODAY, timeZone: TZ, now: NOW };

beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

describe("Ask", () => {
  it("finds things, people by nickname, journal, money and chat in one search", async () => {
    await createItem(db, { type: "memory", title: "Car is parked at B2-14", originalText: "car B2-14 pe parked hai" });
    await createItem(db, { type: "list_item", list: "watch", title: "Past Lives", notes: "watch with Chiku" });
    await createPerson(db, { name: "Chitrakshi", aliases: ["Chiku"], relation: "wife" });
    await db.query(
      `insert into journal_entries (client_id, entry_date, kind, original_text) values ('j-1-xxxxxxxx', '2026-12-18', 'text', 'Long walk with Chiku, felt calm')`,
    );
    await db.query(`insert into spends (source, amount, merchant, category, spent_at) values ('manual', 450, 'Swiggy', 'food', now())`);

    const chiku = await askEverything(db, "what did I want to watch with Chiku?");
    expect(chiku.items.map((i) => i.title)).toContain("Past Lives");
    expect(chiku.people.map((p) => p.name)).toEqual(["Chitrakshi"]);
    expect(chiku.journal).toHaveLength(1);

    const car = await askEverything(db, "where is the car");
    expect(car.items[0]?.title).toBe("Car is parked at B2-14");

    const swiggy = await askEverything(db, "swiggy");
    expect(swiggy.spends.map((s) => s.merchant)).toEqual(["Swiggy"]);

    expect(await askEverything(db, "the and of")).toEqual({ q: "the and of", items: [], people: [], journal: [], spends: [], chat: [] });
  });

  it("tells questions from captures", () => {
    for (const q of ["where did I park?", "When is the car service", "car service kab hai", "Rahul ka number kya hai", "who is Aarav"]) {
      expect(looksLikeQuestion(q), q).toBe(true);
    }
    for (const c of ["buy milk", "remind me to call mom at 6", "watched Dune, loved it", "note: car at B2-14"]) {
      expect(looksLikeQuestion(c), c).toBe(false);
    }
  });

  it("gives Magnus the matching people and journal when the message is a question", async () => {
    await createPerson(db, { name: "Chitrakshi", aliases: ["Chiku"], relation: "wife", birthday: "1904-12-19" });
    let seen: BrainInput | null = null;
    const brain: Brain = {
      async process(i: BrainInput): Promise<BrainOutput> { seen = i; return { actions: [], reply: "19 Dec.", invalid: 0, model: "claude-haiku-5-5" }; },
    };
    await processCapture({ db, brain, timeZone: TZ, now: () => NOW, transcriber: null, organize: true },
      { clientId: "ask-1-xxxxxxxx", kind: "text", text: "when is Chiku's birthday?" });
    expect(seen!.recall?.join("\n")).toMatch(/Chitrakshi \| Chiku \| wife \| 1904-12-19/);

    await processCapture({ db, brain, timeZone: TZ, now: () => NOW, transcriber: null, organize: true },
      { clientId: "ask-2-xxxxxxxx", kind: "text", text: "buy a gift for Chiku" });
    expect(seen!.recall ?? null).toBeNull();
  });

  it("only lists things in the recall when the organize context doesn't carry them", () => {
    const r = { q: "x", items: [{ type: "memory", list: null, status: "active", title: "Car at B2", original_text: null, notes: null } as unknown as Item & { rank: number }], people: [], journal: [], spends: [], chat: [] };
    expect(describeRecall(r, { includeItems: false })).toEqual([]);
    expect(describeRecall(r, { includeItems: true }).join("\n")).toMatch(/Car at B2/);
  });
});

describe("On my mind", () => {
  it("groups open things by when they come back, and flags the ones with no way back", async () => {
    await createItem(db, { type: "todo", title: "Pay electricity bill", dueDate: "2026-12-17" });
    await createItem(db, { type: "reminder", title: "Call mom", remindAt: "2026-12-20T12:30:00Z" });
    await createItem(db, { type: "todo", title: "Book car service", dueDate: "2026-12-24" });
    await createItem(db, { type: "todo", title: "Renew passport", dueDate: "2027-02-01" });
    await createItem(db, { type: "todo", title: "Fix the shelf" });
    await createItem(db, { type: "idea", title: "Podcast about cricket", someday: true });
    await createItem(db, { type: "waiting_on", title: "Refund from Amazon" });
    await createItem(db, { type: "list_item", list: "watch", title: "Dune" });
    await createItem(db, { type: "memory", title: "Car at B2-14" });
    await createItem(db, { type: "todo", title: "Done already", status: "done" });
    await createItem(db, { type: "event", title: "Dinner last week", eventStart: "2026-12-12T14:00:00Z" });
    const paused = await createItem(db, { type: "follow_up", title: "Tell Rahul about the trip" });
    await db.query(`update items set status = 'paused', resume_trigger = $2::jsonb where id = $1`, [paused.id, JSON.stringify({ kind: "person", who: "Rahul" })]);

    const view = await onMyMind(db, opts);
    const titles = Object.fromEntries(view.groups.map((g) => [g.key, g.items.map((i) => i.title)]));
    expect(titles).toEqual({
      overdue: ["Pay electricity bill"],
      today: ["Call mom"],
      week: ["Book car service"],
      later: ["Renew passport"],
      person: ["Tell Rahul about the trip"],
      waiting: ["Refund from Amazon"],
      someday: ["Podcast about cricket"],
      no_way_back: ["Fix the shelf"],
    });
    expect(view.total).toBe(8);
    expect(view.groups.find((g) => g.key === "week")!.items[0]!.back_on).toBe("2026-12-24");
  });

  it("uses the local day of a reminder, not the UTC one", () => {
    // 20:00 UTC on the 20th is 01:30 on the 21st in India: tomorrow, so this week.
    const i = { status: "active", someday: false, type: "reminder", resume_trigger: null, due_date: null, remind_at: "2026-12-20T20:00:00Z", event_start: null, event_end: null, pause_reason: null } as unknown as Item;
    expect(placeOnMind(i, TODAY, TZ, NOW)).toEqual({ group: "week", back_on: "2026-12-21", back_with: null });
  });
});

describe("Sunday sweep", () => {
  it("shows the week, what's open, what's coming, and keeps how clear your mind feels", async () => {
    const WEEK = "2026-12-18T06:00:00Z";
    await createItem(db, { type: "todo", title: "Pay electricity bill", dueDate: "2026-12-17", createdAt: WEEK });
    await createItem(db, { type: "todo", title: "Fix the shelf", createdAt: WEEK });
    await createItem(db, { type: "todo", title: "Book car service", dueDate: "2026-12-24", createdAt: WEEK });
    await createItem(db, { type: "idea", title: "Podcast", someday: true, createdAt: WEEK });
    await createItem(db, { type: "todo", title: "Old idea", someday: true, createdAt: "2026-11-01T00:00:00Z" });
    await createItem(db, { type: "todo", title: "Gym", status: "done", createdAt: WEEK });
    await db.query(`insert into captures (client_id, kind, text, status, captured_at) values
      ('c-1-xxxxxxxx', 'text', 'a', 'processed', '2026-12-15T06:00:00Z'),
      ('c-2-xxxxxxxx', 'text', 'b', 'processed', '2026-12-15T08:00:00Z'),
      ('c-3-xxxxxxxx', 'text', 'c', 'processed', '2026-12-19T06:00:00Z'),
      ('c-4-xxxxxxxx', 'text', 'd', 'processed', '2026-12-01T06:00:00Z')`);

    const s = await weeklySweep(db, opts);
    expect(s.from).toBe("2026-12-14");
    expect(s.week).toEqual({ captures: 3, daysCaptured: 2, filed: 5, done: 1 });
    expect(s.open.map((i) => i.title)).toEqual(["Pay electricity bill", "Fix the shelf"]);
    expect(s.coming.map((i) => i.title)).toEqual(["Book car service"]);
    expect(s.cameIn.map((i) => i.title)).toEqual(["Podcast"]);
    expect(s.done).toBeNull();

    await closeSweep(db, TODAY, { mindClear: 4, note: "  feels lighter " });
    const after = await weeklySweep(db, opts);
    expect(after.done).toMatchObject({ week: TODAY, mindClear: 4, note: "feels lighter" });
    await closeSweep(db, TODAY, { mindClear: 5 });
    expect((await weeklySweep(db, opts)).history.map((h) => h.mindClear)).toEqual([5]);
  });
});
