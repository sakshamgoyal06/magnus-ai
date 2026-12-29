import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainAction, BrainInput, BrainOutput, SaveItem } from "../ai/brain.js";
import { fastPath } from "../ai/fastpath.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { processCapture, undoCapture, type CaptureDeps } from "./captures.js";
import { createItem, findDuplicate, getItem, listItems } from "./items.js";
import { recentLessons } from "./lessons.js";
import { createList, findList, listLists, mergeList } from "./lists.js";
import { decideCandidate, journalCandidates, moveItem, organizeContext, unsorted } from "./organize.js";
import { listPeople, listView, peopleFor, resolvePerson, tagPerson } from "./people.js";
import { searchItems } from "./search.js";

const blank: SaveItem = {
  type: "list_item", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null,
  event_start: null, event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null,
  url: null, goal_id: null, fit: null, progress: null,
};

class FakeBrain implements Brain {
  calls: BrainInput[] = [];
  constructor(private respond: (i: BrainInput) => BrainAction[] | BrainOutput) {}
  async process(i: BrainInput): Promise<BrainOutput> {
    this.calls.push(i);
    const r = this.respond(i);
    return Array.isArray(r) ? { actions: r, reply: null, invalid: 0, model: "claude-haiku-5-5" } : r;
  }
}

let db: Db;
let n = 0;
const now = () => new Date("2026-12-10T12:00:00Z");
const deps = (brain: Brain, organize = true): CaptureDeps => ({ db, brain, timeZone: "Asia/Kolkata", now, transcriber: null, organize });
const capture = (brain: Brain, text: string, organize = true) =>
  processCapture(deps(brain, organize), { clientId: `c-${++n}`, kind: "text", text });

beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

describe("lists", () => {
  it("has the nine starter lists and finds lists by name as said", async () => {
    const lists = await listLists(db);
    expect(lists.map((l) => l.slug)).toEqual(["watch", "songs", "read", "ideas", "poetry", "stories", "travel", "food", "wishlist"]);
    await createList(db, { name: "Gift ideas for Mom" });
    expect((await findList(db, "my gift ideas for mom list"))?.slug).toBe("gift-ideas-for-mom");
    expect((await findList(db, "watchlist"))?.slug).toBe("watch");
    expect(await findList(db, "nothing like this")).toBeNull();
  });

  it("merges a list made by accident into another", async () => {
    const a = await createList(db, { name: "Bangalore stuff" });
    const b = await createList(db, { name: "Bangalore move" });
    await createItem(db, { type: "list_item", list: a.slug, title: "Find a flat" });
    expect(await mergeList(db, a.slug, b.slug)).toEqual({ moved: 1 });
    expect((await listItems(db, { list: b.slug })).map((i) => i.title)).toEqual(["Find a flat"]);
    expect((await listLists(db)).some((l) => l.slug === a.slug)).toBe(false);
  });
});

describe("capture with organize", () => {
  it("shows the model your lists, people, fixes and matching stored things", async () => {
    await createItem(db, { type: "memory", title: "Car parked at B2-14", originalText: "car is at B2-14 in the mall" });
    await resolvePerson(db, "Riya", { relation: "wife" });
    const brain = new FakeBrain(() => ({ actions: [], reply: "B2-14, in the mall.", invalid: 0 }));
    const r = await capture(brain, "where did I park the car?");
    expect(r.reply).toBe("B2-14, in the mall.");
    const o = brain.calls[0]!.organize!;
    expect(o.lists.find((l) => l.slug === "watch")?.description).toMatch(/Films/);
    expect(o.people[0]).toMatchObject({ name: "Riya", relation: "wife" });
    expect(o.related.map((x) => x.title)).toContain("Car parked at B2-14");
  });

  it("older apps get no organize context and never get a list they can't show", async () => {
    const brain = new FakeBrain(() => [{ tool: "save_item", input: { ...blank, title: "Silk scarf", list: "gifts" } }]);
    await capture(brain, "silk scarf for mom", false);
    expect(brain.calls[0]!.organize).toBeFalsy();
    const [item] = await listItems(db);
    expect(item!.list).toBeNull();
    expect(item!.needs_sort).toBe(false);
  });

  it("makes a list when you name one, and Undo takes it away again", async () => {
    const brain = new FakeBrain(() => [{
      tool: "save_item",
      input: { ...blank, title: "Try Gunpowder", new_list: { name: "Goa trip", description: "Plans for Goa", template: "place" }, confidence: 0.95 },
    }]);
    const r = await capture(brain, "add try Gunpowder to my Goa trip list");
    const card = r.cards[0]!;
    expect(card.kind).toBe("saved");
    if (card.kind !== "saved") throw new Error();
    expect(card.newList).toEqual({ slug: "goa-trip", name: "Goa trip" });
    // A new list is a rule-based "check": filed, shown as a guess.
    expect(card.item).toMatchObject({ list: "goa-trip", confidence: 0.7, routed_by: "claude-haiku-5-5", needs_sort: false });
    expect(card.check).toEqual(["new_list"]);

    await undoCapture(db, r.captureId, "Asia/Kolkata", now());
    expect((await listLists(db)).some((l) => l.slug === "goa-trip")).toBe(false);
    expect(await listItems(db)).toHaveLength(0);
  });

  it("files a fair guess with its alternatives, and sends a can't-tell to Unsorted", async () => {
    const brain = new FakeBrain(() => [
      { tool: "save_item", input: { ...blank, title: "Dune", list: "watch", confidence: 0.6, alternatives: [{ type: "list_item", list: "read" }] } },
      { tool: "save_item", input: { ...blank, type: "todo", title: "That thing Aman said", confidence: 0.3, alternatives: [{ type: "memory", list: null }] } },
    ]);
    await capture(brain, "Dune. and that thing Aman said");
    const items = await listItems(db);
    const dune = items.find((i) => i.title === "Dune")!;
    expect(dune.alternatives).toEqual([{ type: "list_item", list: "read" }]);
    expect(dune.needs_sort).toBe(false);
    expect((await unsorted(db)).map((i) => i.title)).toEqual(["That thing Aman said"]);
  });

  it("matches before making: the same title isn't saved twice, and she's marked as wanting it", async () => {
    await createItem(db, { type: "list_item", list: "watch", title: "Panchayat" });
    const brain = new FakeBrain(() => [{
      tool: "save_item", input: { ...blank, title: "Panchayat", list: "watch", confidence: 0.95, people: [{ name: "wife", role: "wants" }] },
    }]);
    const r = await capture(brain, "she wants to watch Panchayat too");
    expect(r.cards[0]!.kind).toBe("duplicate");
    const items = await listItems(db);
    expect(items).toHaveLength(1);
    const tags = (await peopleFor(db, [items[0]!.id])).get(items[0]!.id)!;
    expect(tags.map((t) => [t.name, t.role])).toEqual([["Wife", "wants"]]);
    expect((await listPeople(db))[0]!.relation).toBe("wife");

    await undoCapture(db, r.captureId, "Asia/Kolkata", now());
    expect(await listPeople(db)).toHaveLength(0);
    expect(await listItems(db)).toHaveLength(1);
  });

  it("learns a name for a person first known only as 'wife'", async () => {
    await resolvePerson(db, "wife");
    const brain = new FakeBrain(() => [{ tool: "remember_person", input: { name: "Riya", aliases: ["Ri"], relation: "wife", birthday: null, tastes: "slow romance, no horror" } }]);
    const r = await capture(brain, "my wife's name is Riya, I call her Ri");
    const people = await listPeople(db);
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ name: "Riya", relation: "wife", tastes: "slow romance, no horror" });
    expect(people[0]!.aliases.sort()).toEqual(["Ri", "Wife"]);
    expect(r.cards[0]).toMatchObject({ kind: "person", created: false });

    await undoCapture(db, r.captureId, "Asia/Kolkata", now());
    expect((await listPeople(db))[0]!.name).toBe("Wife");
  });

  it("moves something when you correct it, and remembers the fix", async () => {
    const item = await createItem(db, { type: "list_item", list: "read", title: "Dune", originalText: "Dune" });
    const together = await createList(db, { name: "Both of us" });
    const brain = new FakeBrain(() => [{ tool: "move_item", input: { item_id: item.id, list: "both of us", type: null, new_list_name: null } }]);
    const r = await capture(brain, "no, that's for the both of us list");
    expect(r.cards[0]).toMatchObject({ kind: "moved", from: { list: "read", type: "list_item" } });
    expect((await getItem(db, item.id))!).toMatchObject({ list: together.slug, routed_by: "you" });
    const [lesson] = await recentLessons(db);
    expect(lesson).toMatchObject({ words: "Dune", from_list: "read", to_list: together.slug });
    expect((await organizeContext(db, "anything", { canCreateLists: true })).lessons[0]).toContain("Dune");

    await undoCapture(db, r.captureId, "Asia/Kolkata", now());
    expect((await getItem(db, item.id))!.list).toBe("read");
  });

  it("keeps feelings from chat as journal candidates, saving nothing", async () => {
    const brain = new FakeBrain(() => ({
      actions: [{ tool: "journal_candidate", input: { text: "today felt light after the run" } }], reply: "Love that.", invalid: 0,
    }));
    const r = await capture(brain, "today felt light after the run");
    expect(r.cards).toHaveLength(0);
    expect(await listItems(db)).toHaveLength(0);
    const [row] = await db.query<{ journal_candidates: unknown }>(`select journal_candidates from captures where id = $1`, [r.captureId]);
    expect(row!.journal_candidates).toEqual([{ text: "today felt light after the run", state: "pending" }]);
    const pending = await journalCandidates(db);
    expect(pending).toEqual([expect.objectContaining({ captureId: r.captureId, index: 0, text: "today felt light after the run" })]);
    expect(await decideCandidate(db, r.captureId, 0, "skipped")).toBe("today felt light after the run");
    expect(await journalCandidates(db)).toEqual([]);
    expect(await decideCandidate(db, r.captureId, 0, "kept")).toBeNull();
  });

  it("keeps a write-up of the day straight in the journal, with a card and an undo", async () => {
    const day = "today we made naan with paneer at home, I finished the test, went to the gym, a very good day";
    const brain = new FakeBrain(() => ({
      actions: [{ tool: "journal_candidate", input: { text: day, whole_entry: true } }], reply: "Sounds like a full day.", invalid: 0,
    }));
    const r = await processCapture({ ...deps(brain), journalCard: true }, { clientId: `c-${++n}`, kind: "voice", text: day });
    expect(r.cards).toEqual([{ kind: "journal", text: day }]);
    expect(await journalCandidates(db)).toEqual([]);
    const entries = await db.query<{ client_id: string; original_text: string; entry_date: string }>(`select client_id, original_text, entry_date from journal_entries`);
    expect(entries).toEqual([{ client_id: `chat-${r.captureId}-0`, original_text: day, entry_date: "2026-12-10" }]);

    await undoCapture(db, r.captureId, "Asia/Kolkata", now());
    expect(await db.query(`select 1 from journal_entries`)).toHaveLength(0);
  });

  it("puts something heavy in the journal even when asked to note it, and only there", async () => {
    const words = "note this: I miss him a lot today";
    const brain = new FakeBrain(() => ({
      actions: [
        { tool: "save_item", input: { type: "moment", title: "I miss him a lot today", original_text: "I miss him a lot today" } as never },
        { tool: "journal_candidate", input: { text: "I miss him a lot today", whole_entry: false, heavy: true } },
      ], reply: "I'm here.", invalid: 0,
    }));
    const r = await processCapture({ ...deps(brain), journalCard: true }, { clientId: `c-${++n}`, kind: "text", text: words });
    expect(r.cards).toEqual([{ kind: "journal", text: "I miss him a lot today" }]);
    expect(await listItems(db)).toHaveLength(0);
    expect(await db.query(`select 1 from journal_entries`)).toHaveLength(1);
  });

  it("files the day write-up for older apps too, without a card they can't show", async () => {
    const brain = new FakeBrain(() => ({
      actions: [{ tool: "journal_candidate", input: { text: "long day, but good", whole_entry: true } }], reply: "Glad.", invalid: 0,
    }));
    const r = await capture(brain, "long day, but good");
    expect(r.cards).toHaveLength(0);
    expect(await db.query(`select 1 from journal_entries`)).toHaveLength(1);
  });
});

describe("watching together", () => {
  it("shows what neither of you has seen, and what you loved that she hasn't", async () => {
    const riya = (await resolvePerson(db, "Riya", { relation: "wife" })).person;
    const pastLives = await createItem(db, { type: "list_item", list: "watch", title: "Past Lives" });
    const panchayat = await createItem(db, { type: "list_item", list: "watch", title: "Panchayat" });
    const seenByHer = await createItem(db, { type: "list_item", list: "watch", title: "Oppenheimer" });
    await createItem(db, { type: "list_item", list: "watch", title: "Dune Part Two", status: "done", rating: "loved" });
    await tagPerson(db, panchayat.id, riya.id, "wants");
    await tagPerson(db, seenByHer.id, riya.id, "seen");

    const together = await listView(db, "watch", "together", riya.id);
    expect(together.map((i) => i.title)).toEqual(["Panchayat", "Past Lives"]);
    expect(together[0]!.people.map((p) => p.role)).toEqual(["wants"]);
    expect((await listView(db, "watch", "recommend", riya.id)).map((i) => i.title)).toEqual(["Dune Part Two"]);
    expect((await listView(db, "watch", "mine", null)).map((i) => i.title).sort()).toEqual(["Oppenheimer", "Panchayat", "Past Lives"]);
    expect(pastLives.status).toBe("active");
  });
});

describe("moving and matching", () => {
  it("moving out of Unsorted counts as a fix and clears the tray", async () => {
    const item = await createItem(db, { type: "todo", title: "CA documents", originalText: "CA documents" });
    await db.query(`update items set needs_sort = true where id = $1`, [item.id]);
    const r = await moveItem(db, item.id, { newListName: "Taxes" }, { canCreateLists: true });
    expect(r!.item).toMatchObject({ list: "taxes", type: "list_item", needs_sort: false });
    expect(r!.createdList?.name).toBe("Taxes");
    expect(await unsorted(db)).toHaveLength(0);
    expect((await recentLessons(db))[0]).toMatchObject({ from_list: null, to_list: "taxes" });
  });

  it("finds near-duplicates with a typo, but not short different titles", async () => {
    await createItem(db, { type: "list_item", list: "watch", title: "The Oppenheimer" });
    await createItem(db, { type: "list_item", list: "watch", title: "Up" });
    expect((await findDuplicate(db, { type: "list_item", list: "watch", title: "Oppenhiemer" }))?.title).toBe("The Oppenheimer");
    expect(await findDuplicate(db, { type: "list_item", list: "watch", title: "Us" })).toBeNull();
  });

  it("searches everything stored, in Hinglish too", async () => {
    await createItem(db, { type: "list_item", list: "food", title: "Biryani at Bawarchi", notes: "Goa, near Calangute" });
    await createItem(db, { type: "memory", title: "Maa ka wifi password router pe likha hai" });
    expect((await searchItems(db, "that biryani place in goa?")).map((i) => i.title)).toEqual(["Biryani at Bawarchi"]);
    expect((await searchItems(db, "maa ka wifi kya hai")).map((i) => i.title)).toEqual(["Maa ka wifi password router pe likha hai"]);
  });

  it("the fast path files to a list you made, by its exact name, with no model call", () => {
    const lists = [{ slug: "gift-ideas", name: "Gift ideas", description: null }, { slug: "watch", name: "Watch", description: null }];
    const organize = { lists, canCreateLists: true, people: [], lessons: [], related: [] };
    const r = fastPath({ text: "add silk scarf to gift ideas", images: [], sharedUrl: null, organize });
    expect(r?.actions[0]).toMatchObject({ tool: "save_item", input: { title: "silk scarf", list: "gift-ideas", type: "list_item" } });
    const prefix = fastPath({ text: "gift ideas: kindle", images: [], sharedUrl: null, organize });
    expect(prefix?.actions[0]).toMatchObject({ input: { title: "kindle", list: "gift-ideas" } });
    expect(fastPath({ text: "add Dune to watch", images: [], sharedUrl: null, organize })?.actions[0]).toMatchObject({ input: { list: "watch" } });
  });
});
