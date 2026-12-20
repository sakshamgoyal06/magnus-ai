import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainAction, BrainInput, BrainOutput, SaveItem } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { processCapture } from "./captures.js";
import { checkReasons, closestOpen, CLOSEST_OPEN, defaultDue, ensureWhen } from "./filing.js";
import { createItem, getItem } from "./items.js";
import { recentLessons } from "./lessons.js";
import { lessonFromEdit } from "./organize.js";
import { updateItem } from "./items.js";

const blank: SaveItem = {
  type: "todo", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null,
  event_start: null, event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null,
  url: null, goal_id: null, fit: null, progress: null,
};
const fit = (f: Partial<NonNullable<SaveItem["fit"]>>): SaveItem["fit"] => ({
  minutes: null, energy: null, where: null, with: null, cost: null, tags: [], needs: null, vague: null, first_step: null, ...f,
});

describe("every action gets a when", () => {
  // 2026-12-10 is a Thursday.
  it("picks tomorrow for a plain todo, the coming Saturday for errands, 3 days for things owed", () => {
    expect(defaultDue({ type: "todo", fit: null }, "2026-12-10")).toBe("2026-12-11");
    expect(defaultDue({ type: "todo", fit: fit({ where: "out" }) }, "2026-12-10")).toBe("2026-12-12");
    expect(defaultDue({ type: "todo", fit: fit({ needs: ["out"] }) }, "2026-12-10")).toBe("2026-12-12");
    expect(defaultDue({ type: "todo", fit: fit({ where: "home" }) }, "2026-12-13")).toBe("2026-12-13");
    expect(defaultDue({ type: "waiting_on", fit: null }, "2026-12-10")).toBe("2026-12-13");
    expect(defaultDue({ type: "follow_up", fit: null }, "2026-12-10")).toBe("2026-12-13");
  });

  it("fills a date only when none was said, and only for things to do", () => {
    expect(ensureWhen({ ...blank, title: "call CA" }, "2026-12-10")).toEqual({ item: { ...blank, title: "call CA", due_date: "2026-12-11" }, guessed: true });
    expect(ensureWhen({ ...blank, due_date: "2026-12-20" }, "2026-12-10").guessed).toBe(false);
    expect(ensureWhen({ ...blank, type: "reminder", remind_at: "2026-12-10T21:00:00+05:30" }, "2026-12-10").guessed).toBe(false);
    expect(ensureWhen({ ...blank, due_date: "2026-12-12", when_guessed: true }, "2026-12-10").guessed).toBe(true);
    for (const type of ["list_item", "idea", "memory", "moment", "shopping"] as const) {
      expect(ensureWhen({ ...blank, type }, "2026-12-10").item.due_date).toBeNull();
    }
  });
});

describe("unsure mark", () => {
  it("comes from rules, not the model's number", () => {
    expect(checkReasons({ modelConfidence: 0.6, alternatives: 0, createdList: false, createdPerson: false, whenGuessed: false }))
      .toEqual({ reasons: [], confidence: 0.95 });
    expect(checkReasons({ modelConfidence: 0.7, alternatives: 1, createdList: false, createdPerson: false, whenGuessed: false }))
      .toEqual({ reasons: ["close_call"], confidence: 0.7 });
    expect(checkReasons({ modelConfidence: 0.85, alternatives: 1, createdList: false, createdPerson: true, whenGuessed: false }))
      .toEqual({ reasons: ["new_person"], confidence: 0.7 });
    // A picked date shows on the card but doesn't make the placement a guess.
    expect(checkReasons({ modelConfidence: 0.9, alternatives: 0, createdList: false, createdPerson: false, whenGuessed: true }))
      .toEqual({ reasons: ["date"], confidence: 0.95 });
  });
});

let db: Db;
let n = 0;
const now = () => new Date("2026-12-10T12:00:00Z");
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

class FakeBrain implements Brain {
  calls: BrainInput[] = [];
  constructor(private respond: (i: BrainInput) => BrainAction[]) {}
  async process(i: BrainInput): Promise<BrainOutput> {
    this.calls.push(i);
    return { actions: this.respond(i), reply: null, invalid: 0, model: "claude-haiku-5-5" };
  }
}
const capture = (brain: Brain, text: string) =>
  processCapture({ db, brain, timeZone: "Asia/Kolkata", now, transcriber: null, organize: true }, { clientId: `f-${++n}`, kind: "text", text });

describe("match before make", () => {
  it("shows Magnus the closest open items, not all of them", async () => {
    for (let i = 0; i < 40; i++) await createItem(db, { type: "todo", title: `Filler task ${i}`, source: "text" });
    const bill = await createItem(db, { type: "todo", title: "Pay electricity bill", source: "text" });
    for (let i = 40; i < 50; i++) await createItem(db, { type: "todo", title: `Filler task ${i}`, source: "text" });
    const found = await closestOpen(db, "paid the electricity bill", "2026-12-10", "Asia/Kolkata");
    expect(found.length).toBeLessThanOrEqual(CLOSEST_OPEN);
    expect(found[0]!.id).toBe(bill.id);
  });

  it("keeps today's and the latest items in view for 'done' and corrections", async () => {
    const due = await createItem(db, { type: "todo", title: "Biweekly update", dueDate: "2026-12-10", source: "text" });
    for (let i = 0; i < 30; i++) await createItem(db, { type: "todo", title: `Old ${i}`, source: "text" });
    const latest = await createItem(db, { type: "list_item", list: "watch", title: "Dune", source: "text" });
    const found = (await closestOpen(db, "what's left?", "2026-12-10", "Asia/Kolkata")).map((i) => i.id);
    expect(found).toContain(due.id);
    expect(found).toContain(latest.id);
  });

  it("passes only the closest items to the model", async () => {
    for (let i = 0; i < 60; i++) await createItem(db, { type: "todo", title: `Filler ${i}`, source: "text" });
    const brain = new FakeBrain(() => []);
    await capture(brain, "hello");
    expect(brain.calls[0]!.openItems.length).toBeLessThanOrEqual(CLOSEST_OPEN);
  });
});

describe("capture receipts", () => {
  it("dates an undated todo and says so on the card", async () => {
    const brain = new FakeBrain(() => [{ tool: "save_item", input: { ...blank, title: "Call the CA", confidence: 0.9 } }]);
    const r = await capture(brain, "call the CA");
    const card = r.cards[0]!;
    if (card.kind !== "saved") throw new Error(card.kind);
    expect(card.item.due_date).toBe("2026-12-11");
    expect(card.whenGuessed).toBe(true);
    expect(card.check).toEqual(["date"]);
    expect(card.item.confidence).toBe(0.95);
  });

  it("marks a filing that made a new person", async () => {
    const brain = new FakeBrain(() => [{
      tool: "save_item", input: { ...blank, type: "list_item", list: "watch", title: "Dune", confidence: 0.9, people: [{ name: "Rohan", role: "wants" }] },
    }]);
    const r = await capture(brain, "Rohan wants to watch Dune");
    const card = r.cards[0]!;
    if (card.kind !== "saved") throw new Error(card.kind);
    expect(card.check).toEqual(["new_person"]);
    expect(card.item.confidence).toBe(0.7);
    expect(card.whenGuessed).toBeUndefined();
  });
});

describe("edits teach the filing", () => {
  it("saves a lesson when Edit changes the list or kind of something Magnus filed", async () => {
    const item = await createItem(db, { type: "list_item", list: "watch", title: "Dune", originalText: "Dune", source: "text" });
    const after = await updateItem(db, item.id, { list: "read" });
    const taught = await lessonFromEdit(db, item, after!);
    expect(taught.routed_by).toBe("you");
    const [lesson] = await recentLessons(db, 5);
    expect(lesson).toMatchObject({ words: "Dune", from_list: "watch", to_list: "read" });
  });

  it("ignores edits that don't move it, and things you made yourself", async () => {
    const item = await createItem(db, { type: "todo", title: "Gym", source: "text" });
    await lessonFromEdit(db, item, (await updateItem(db, item.id, { title: "Gym 6am" }))!);
    const mine = await createItem(db, { type: "list_item", list: "watch", title: "Up", source: "app" });
    await lessonFromEdit(db, mine, (await updateItem(db, mine.id, { list: "read" }))!);
    expect(await recentLessons(db, 5)).toHaveLength(0);
    expect((await getItem(db, mine.id))!.routed_by).not.toBe("you");
  });
});
