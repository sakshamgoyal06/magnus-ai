import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainAction, BrainInput, BrainOutput, SaveItem } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { processCapture, type CaptureDeps } from "./captures.js";
import { createItem, listItems } from "./items.js";
import { createPerson, listPeople, matchPeople, mergePeople, peopleFor, tagPerson } from "./people.js";
import { buildToday } from "./today.js";

const blank: SaveItem = {
  type: "reminder", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null,
  event_start: null, event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null,
  url: null, goal_id: null, fit: null, progress: null,
};

class FakeBrain implements Brain {
  calls = 0;
  constructor(private respond: (i: BrainInput) => BrainAction[]) {}
  async process(i: BrainInput): Promise<BrainOutput> {
    this.calls++;
    return { actions: this.respond(i), reply: null, invalid: 0, model: "claude-haiku-5-5" };
  }
}

let db: Db;
let n = 0;
const now = () => new Date("2026-12-15T06:00:00Z");
const deps = (brain: Brain): CaptureDeps => ({ db, brain, timeZone: "Asia/Kolkata", now, transcriber: null, organize: true });
const capture = (brain: Brain, text: string) => processCapture(deps(brain), { clientId: `cs-${++n}-xxxxxxxx`, kind: "text", text });

beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

describe("same words sent again", () => {
  const words = "remind me every Sunday evening to plan the meals";
  const brain = () => new FakeBrain(() => [{ tool: "save_item", input: { ...blank, title: "Plan the meals", remind_at: "2026-12-20T12:30:00Z" } }]);

  it("files nothing new when the same words come again within minutes", async () => {
    const b = brain();
    await capture(b, words);
    const again = await capture(b, words + "!");
    expect(b.calls).toBe(1);
    expect(again.cards.map((c) => c.kind)).toEqual(["duplicate"]);
    expect(again.reply).toMatch(/Already saved/);
    expect(await listItems(db)).toHaveLength(1);
  });

  it("files again after the window, and never blocks short messages", async () => {
    const b = brain();
    await capture(b, words);
    await db.query(`update captures set created_at = now() - interval '30 minutes'`);
    await capture(b, words);
    expect(b.calls).toBe(2);

    const s = new FakeBrain(() => [{ tool: "save_item", input: { ...blank, type: "todo", title: "Call" } }]);
    await capture(s, "call mom");
    await capture(s, "call mom");
    expect(s.calls).toBe(2);
  });

  it("an earlier attempt that filed nothing doesn't count", async () => {
    const talk = new FakeBrain(() => []);
    await capture(talk, words);
    const b = brain();
    await capture(b, words);
    expect(b.calls).toBe(1);
  });
});

describe("one person, two rows", () => {
  it("merges Chiku into Chitrakshi: links move, the name becomes a nickname", async () => {
    const chiku = await createPerson(db, { name: "Chiku", birthday: "1996-12-19" });
    const her = await createPerson(db, { name: "Chitrakshi", relation: "wife" });
    const gift = await createItem(db, { type: "list_item", list: "wishlist", title: "Earrings" });
    const film = await createItem(db, { type: "list_item", list: "watch", title: "Past Lives" });
    await tagPerson(db, gift.id, chiku.id, "for");
    await tagPerson(db, film.id, chiku.id, "wants");
    await tagPerson(db, film.id, her.id, "wants");

    const merged = await mergePeople(db, chiku.id, her.id);
    expect(merged!.aliases).toContain("Chiku");
    expect(merged!.birthday).toBe("1996-12-19");
    expect(merged!.relation).toBe("wife");
    expect((await listPeople(db)).map((p) => p.name)).toEqual(["Chitrakshi"]);
    const tags = await peopleFor(db, [gift.id, film.id]);
    expect(tags.get(gift.id)!.map((t) => [t.name, t.role])).toEqual([["Chitrakshi", "for"]]);
    expect(tags.get(film.id)!.map((t) => [t.name, t.role])).toEqual([["Chitrakshi", "wants"]]);
    expect((await matchPeople(db, "chiku")).map((p) => p.id)).toEqual([her.id]);
  });
});

describe("catch up", () => {
  it("lists what slipped, including a reminder from an earlier day", async () => {
    await createItem(db, { type: "todo", title: "Renew insurance", dueDate: "2026-12-10" });
    await createItem(db, { type: "reminder", title: "Call the plumber", remindAt: "2026-12-12T05:00:00Z" });
    await createItem(db, { type: "todo", title: "Today thing", dueDate: "2026-12-15" });
    await createItem(db, { type: "todo", title: "Someday thing", dueDate: "2026-12-01", someday: true });
    await db.query(`insert into app_meta (key, value) values ('last_open', '{"day":"2026-12-14"}'::jsonb)`);
    const t = await buildToday(db, "2026-12-15", "Asia/Kolkata");
    expect(t.overdue.map((i) => i.title)).toEqual(["Renew insurance", "Call the plumber"]);
  });
});
