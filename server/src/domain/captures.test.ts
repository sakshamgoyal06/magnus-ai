import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainInput, BrainOutput, SaveItem } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { processCapture, undoCapture, type CaptureDeps } from "./captures.js";
import { createItem, getItem, listItems } from "./items.js";
import { activeMode, startMode } from "./modes.js";

const blank: SaveItem = {
  type: "todo", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null,
  event_start: null, event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null,
  url: null, fit: null, progress: null,
};

class FakeBrain implements Brain {
  calls: BrainInput[] = [];
  constructor(private respond: (i: BrainInput) => BrainOutput) {}
  async process(i: BrainInput) { this.calls.push(i); return this.respond(i); }
}

let db: Db;
const now = () => new Date("2026-12-02T16:00:00Z"); // 21:30 IST
const deps = (brain: Brain): CaptureDeps => ({
  db, brain, timeZone: "Asia/Kolkata", now,
  transcriber: { transcribe: async () => ({ text: "kal subah 9 baje Mummy ko call karna, aur Friday tak rent pay karna hai", language: "hin" }) },
});
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

describe("capture pipeline", () => {
  it("turns a Hinglish voice note into a reminder and a todo, keeping the words", async () => {
    const brain = new FakeBrain(() => ({
      reply: null, invalid: 0,
      actions: [
        { tool: "save_item", input: { ...blank, type: "reminder", title: "Call Mummy", original_text: "kal subah 9 baje Mummy ko call karna", remind_at: "2026-12-03T09:00:00+05:30", pillar: "joy" } },
        { tool: "save_item", input: { ...blank, type: "todo", title: "Pay rent", original_text: "Friday tak rent pay karna hai", due_date: "2026-12-04", pillar: "wealth" } },
      ],
    }));
    const r = await processCapture(deps(brain), { clientId: "c1", kind: "voice", audio: { data: Buffer.from("x"), mimeType: "audio/m4a" } });
    expect(r.status).toBe("processed");
    expect(r.transcript).toContain("Mummy");
    expect(r.cards.map((c) => c.kind)).toEqual(["saved", "saved"]);
    const items = await listItems(db);
    expect(items.find((i) => i.title === "Call Mummy")!.remind_at).toBe("2026-12-03T03:30:00.000Z");
    expect(items.find((i) => i.title === "Pay rent")!.original_text).toBe("Friday tak rent pay karna hai");
    expect(brain.calls[0].today).toBe("2026-12-02");
  });

  it("voice notes are tidied by the tidier before filing; the heard words are kept; failures file as heard", async () => {
    await db.query(`insert into people (name, aliases) values ('Rohan', '{Ro}')`);
    const seen: { text: string; terms: string[] }[] = [];
    const tidier = {
      async tidy(i: { text: string; terms: string[] }) {
        seen.push(i);
        if (i.text.includes("boom")) throw new Error("timeout");
        return { text: "Parso 6 baje Rohan ko call karna.", model: "claude-haiku-5-5", usage: { input: 50, output: 12 } };
      },
    };
    const brain = new FakeBrain((i) => ({ reply: null, invalid: 0, actions: [{ tool: "save_item", input: { ...blank, type: "reminder", title: "Call Rohan", original_text: i.text } }] }));
    const r = await processCapture({ ...deps(brain), tidier }, { clientId: "v1", kind: "voice", text: "Paris so 6 but je Rohan ko call karna" });
    expect(r.status).toBe("processed");
    expect(r.tidied).toBe("Parso 6 baje Rohan ko call karna.");
    expect(brain.calls[0].text).toBe("Parso 6 baje Rohan ko call karna.");
    expect(seen[0].terms).toEqual(expect.arrayContaining(["Rohan", "Ro"]));
    const [cap] = await db.query<{ text: string; result: { heard?: string } }>(`select text, result from captures where id = $1`, [r.captureId]);
    expect(cap.text).toBe("Parso 6 baje Rohan ko call karna.");
    expect(cap.result.heard).toBe("Paris so 6 but je Rohan ko call karna");
    const [use] = await db.query<{ n: number }>(`select count(*)::int as n from ai_usage where kind = 'voice_tidy'`);
    expect(use.n).toBe(1);

    // The tidier failing never blocks filing.
    const r2 = await processCapture({ ...deps(brain), tidier }, { clientId: "v2", kind: "voice", text: "boom goes the dynamite today" });
    expect(r2.status).toBe("processed");
    expect(r2.tidied).toBeUndefined();
    expect(brain.calls[1].text).toBe("boom goes the dynamite today");

    // Typed text and very short voice notes are left alone.
    await processCapture({ ...deps(brain), tidier }, { clientId: "t1", kind: "text", text: "Paris so 6 but je call" });
    await processCapture({ ...deps(brain), tidier }, { clientId: "v3", kind: "voice", text: "buy milk" });
    expect(seen).toHaveLength(2);
  });

  it("is idempotent on client id (offline queue retries)", async () => {
    const brain = new FakeBrain(() => ({ reply: null, invalid: 0, actions: [{ tool: "save_item", input: { ...blank, title: "Buy imli", type: "shopping" } }] }));
    await processCapture(deps(brain), { clientId: "same", kind: "text", text: "buy imli" });
    const again = await processCapture(deps(brain), { clientId: "same", kind: "text", text: "buy imli" });
    expect(brain.calls).toHaveLength(1);
    expect(again.cards).toHaveLength(1);
    expect(await listItems(db)).toHaveLength(1);
  });

  it("groups errands and files poetry under its seed", async () => {
    const brain = new FakeBrain(() => ({
      reply: null, invalid: 0,
      actions: [
        { tool: "save_item", input: { ...blank, type: "shopping", title: "imli", group: "errands" } },
        { tool: "save_item", input: { ...blank, type: "shopping", title: "kela", group: "errands" } },
        { tool: "save_item", input: { ...blank, type: "list_item", list: "poetry", title: "pathar se sakht haath", original_text: "pathar se sakht haath, rui sa fer rahi ho apne chehre pe", poem_seed: "Qabil" } },
      ],
    }));
    const r = await processCapture(deps(brain), { clientId: "c2", kind: "text", text: "..." });
    const [a, b, poem] = r.cards.map((c) => (c as { item: { group_id: string | null; parent_id: string | null; pillar: string | null } }).item);
    expect(a.group_id).not.toBeNull();
    expect(a.group_id).toBe(b.group_id);
    expect(poem.parent_id).not.toBeNull();
    expect(poem.pillar).toBe("joy");
    const seed = await getItem(db, poem.parent_id!);
    expect(seed!.title).toBe("Qabil");
  });

  it("flags duplicates", async () => {
    await createItem(db, { type: "list_item", list: "watch", title: "Past Lives" });
    const brain = new FakeBrain(() => ({ reply: null, invalid: 0, actions: [{ tool: "save_item", input: { ...blank, type: "list_item", list: "watch", title: "Past Lives" } }] }));
    const r = await processCapture(deps(brain), { clientId: "c3", kind: "text", text: "add past lives to watch" });
    expect(r.cards[0].kind).toBe("duplicate");
  });

  it("never turns unanswered words into a moment, but keeps an unanswered photo", async () => {
    const brain = new FakeBrain(() => ({ reply: null, invalid: 1, actions: [] }));
    const r = await processCapture(deps(brain), { clientId: "c4", kind: "text", text: "backfloated for 15 minutes, deeply peaceful" });
    expect(r.cards).toEqual([]);
    expect(r.reply).toContain("note");
    expect(await listItems(db, { type: "moment" })).toHaveLength(0);

    const p = await processCapture(deps(brain), { clientId: "c4b", kind: "photo", images: [{ data: Buffer.from("x"), mimeType: "image/jpeg" }] });
    expect(p.cards[0].kind).toBe("moment_fallback");
  });

  it("marks the capture failed when Claude is unreachable, so the app retries", async () => {
    let fail = true;
    const brain = new FakeBrain(() => { if (fail) throw new Error("overloaded"); return { reply: null, invalid: 0, actions: [{ tool: "save_item", input: { ...blank, title: "Pay rent" } }] }; });
    const first = await processCapture(deps(brain), { clientId: "c5", kind: "text", text: "pay rent" });
    expect(first.status).toBe("failed");
    fail = false;
    const second = await processCapture(deps(brain), { clientId: "c5", kind: "text", text: "pay rent" });
    expect(second.status).toBe("processed");
    expect(await listItems(db)).toHaveLength(1);
  });

  it("updates items and turns on modes, and Undo reverses all of it", async () => {
    const book = await createItem(db, { type: "list_item", list: "read", title: "Sapiens", progress: { current: 100, total: 340, unit: "pages" } });
    const brain = new FakeBrain(() => ({
      reply: null, invalid: 0,
      actions: [
        { tool: "update_item", input: { item_id: book.id, action: "progress", rating: null, note: null, pause_reason: null, resume_on: null, resume_when_person: null, progress_add: 20, progress_set: null, progress_stage: null } },
        { tool: "set_mode", input: { kind: "sick", starts_on: null, ends_on: null, place: null } },
        { tool: "save_item", input: { ...blank, type: "moment", title: "Fever since morning" } },
      ],
    }));
    const r = await processCapture(deps(brain), { clientId: "c6", kind: "text", text: "read 20 pages, I'm sick" });
    expect((await getItem(db, book.id))!.progress).toEqual({ current: 120, total: 340, unit: "pages" });
    expect((await activeMode(db, "2026-12-02"))!.kind).toBe("sick");

    expect(await undoCapture(db, r.captureId, "Asia/Kolkata", now())).toBe(true);
    expect((await getItem(db, book.id))!.progress).toEqual({ current: 100, total: 340, unit: "pages" });
    expect(await activeMode(db, "2026-12-03")).toBeNull();
    expect((await listItems(db)).map((i) => i.title)).toEqual(["Sapiens"]);
    expect(await undoCapture(db, r.captureId, "Asia/Kolkata", now())).toBe(false);
  });

  it("\"I'm back\" ends the mode, and Undo turns it on again", async () => {
    const milk = await createItem(db, { type: "shopping", title: "Milk" });
    await startMode(db, "2026-12-02", "away", { endsOn: "2026-12-06" });
    const seen: (string | null)[] = [];
    const brain = new FakeBrain((i) => { seen.push(i.activeMode); return { reply: "Welcome back.", invalid: 0, actions: [{ tool: "set_mode", input: { kind: "off", starts_on: null, ends_on: null, place: null } }] }; });
    const r = await processCapture(deps(brain), { clientId: "back", kind: "text", text: "I'm back" });
    expect(seen[0]).toContain("Vacation until 2026-12-06. They're off.");
    expect(r.cards).toMatchObject([{ kind: "mode", ended: true, pausedCount: 1 }]);
    expect((await getItem(db, milk.id))!.status).toBe("active");
    await undoCapture(db, r.captureId, "Asia/Kolkata", now());
    expect((await activeMode(db, "2026-12-02"))!.ends_on).toBe("2026-12-06");
    expect((await getItem(db, milk.id))!.status).toBe("paused");
  });

  it("a mode that can't last that long says so and keeps the rest of the message", async () => {
    const brain = new FakeBrain(() => ({ reply: "Rest up.", invalid: 0, actions: [
      { tool: "set_mode", input: { kind: "sick", starts_on: null, ends_on: "2027-02-02", place: null } },
      { tool: "save_item", input: { ...blank, type: "todo", title: "Book the doctor" } },
    ] }));
    const r = await processCapture(deps(brain), { clientId: "long", kind: "text", text: "sick till february, book the doctor" });
    expect(r.reply).toBe("Sick can last at most 14 days.");
    expect((await listItems(db)).map((i) => i.title)).toEqual(["Book the doctor"]);
  });

  it("coaches a task dump: asks first and saves nothing, then saves the plan once it's talked through", async () => {
    const already = await createItem(db, { type: "todo", title: "Renew passport", dueDate: "2026-12-02" });
    const dump = "I need to go to the gym. Then finish the quarterly report. Need to fix the sink. " +
      "I have to pick up the car from service today. Need to pack for the trip.";
    const brain = new FakeBrain((i) => i.coach === "start"
      ? { reply: "Okay, take a breath. Let's go one by one.\n1. When is the trip?", invalid: 0, actions: [{ tool: "save_item", input: { ...blank, title: "Pack for the trip" } }] }
      : i.coach === "continue"
        ? { reply: "Gym now.\nSaved 1 todo.", invalid: 0, actions: [{ tool: "save_item", input: { ...blank, title: "Pack for the trip", due_date: "2026-12-04" } }] }
        : { reply: "Sure.", invalid: 0, actions: [] });

    const first = await processCapture(deps(brain), { clientId: "co1", kind: "text", text: dump,
      calendar: [{ title: "Team standup", start: "2026-12-02T04:30:00Z", end: "2026-12-02T05:00:00Z" }] });
    expect(brain.calls[0].coach).toBe("start");
    expect(brain.calls[0].plate!.some((l) => l.includes("Renew passport") && l.startsWith(already.id))).toBe(true);
    expect(brain.calls[0].plate!.some((l) => l.includes("calendar") && l.includes("10:00-10:30") && l.includes("Team standup"))).toBe(true);
    expect(first.cards).toEqual([]);
    expect((await listItems(db)).map((i) => i.title)).toEqual(["Renew passport"]);

    const second = await processCapture(deps(brain), { clientId: "co2", kind: "text", text: "the trip is on the 5th, leaving at 6" });
    expect(brain.calls[1].coach).toBe("continue");
    expect(second.cards).toHaveLength(1);
    expect((await listItems(db)).map((i) => i.title).sort()).toEqual(["Pack for the trip", "Renew passport"]);

    await processCapture(deps(brain), { clientId: "co3", kind: "text", text: "thanks" });
    expect(brain.calls[2].coach).toBeNull();
    expect(brain.calls[2].plate).toBeNull();
  });

  it("saves a bedtime brain dump at once, however long, and asks nothing", async () => {
    const dump = "Call the bank tomorrow. Need to fix the sink. Buy a gift. Book the train. Pay the rent.";
    const brain = new FakeBrain(() => ({ reply: "Held. Tomorrow starts with the bank.", invalid: 0, actions: [{ tool: "save_item", input: { ...blank, title: "Call the bank" } }] }));
    const r = await processCapture(deps(brain), { clientId: "bed1", kind: "text", text: dump, bedtime: true });
    expect(brain.calls[0]).toMatchObject({ coach: "bed", plate: null });
    expect(brain.calls[0].load!.nudge).toBe(false);
    expect(r.cards).toHaveLength(1);
    // Nothing is left open for the next message to answer.
    await processCapture(deps(brain), { clientId: "bed2", kind: "text", text: "thanks" });
    expect(brain.calls[1].coach).toBeNull();
  });

  it("says take a breath only for the first two dumps, keeps 2-3 things quick, and points out a heavy load once a day", async () => {
    const dump = "I need to go to the gym. Then finish the quarterly report. Need to fix the sink. " +
      "I have to pick up the car from service today. Need to pack for the trip.";
    let n = 0;
    const brain = new FakeBrain(() => ({ reply: "ok", invalid: 0, actions: [{ tool: "save_item", input: { ...blank, title: `Thing ${++n}`, due_date: "2026-12-09" } }] }));
    await processCapture(deps(brain), { clientId: "d1", kind: "text", text: dump });
    expect(brain.calls.at(-1)).toMatchObject({ coach: "start", calm: true });
    // Answers that hold several things carry on the coaching; saving the plan closes it.
    await processCapture(deps(brain), { clientId: "d2", kind: "text", text: "Trip on the 5th, need to finish the report by Friday, fix the sink Saturday and pick up the car at 6" });
    expect(brain.calls.at(-1)!.coach).toBe("continue");
    await processCapture(deps(brain), { clientId: "d3", kind: "text", text: dump + " Also need to call the bank." });
    expect(brain.calls.at(-1)).toMatchObject({ coach: "start", calm: true });
    await processCapture(deps(brain), { clientId: "d4", kind: "text", text: "the trip is on the 5th" });
    expect(brain.calls.at(-1)!.coach).toBe("continue");
    await processCapture(deps(brain), { clientId: "d5", kind: "text", text: dump + " And need to renew the insurance." });
    expect(brain.calls.at(-1)).toMatchObject({ coach: "start", calm: false });
    await processCapture(deps(brain), { clientId: "d6", kind: "text", text: "ok" });

    await processCapture(deps(brain), { clientId: "q1", kind: "text", text: "remind me to call the CA tomorrow and also book the train tickets" });
    expect(brain.calls.at(-1)!.coach).toBe("quick");
    expect(brain.calls.at(-1)!.plate).toBeNull();

    for (let i = 0; i < 8; i++) await createItem(db, { type: "todo", title: `Due ${i}`, dueDate: "2026-12-02" });
    await processCapture(deps(brain), { clientId: "l1", kind: "text", text: "buy a lamp" });
    expect(brain.calls.at(-1)!.load).toMatchObject({ nudge: true });
    expect(brain.calls.at(-1)!.load!.today).toBeGreaterThanOrEqual(8);
    await processCapture(deps(brain), { clientId: "l2", kind: "text", text: "buy a rug" });
    expect(brain.calls.at(-1)!.load!.nudge).toBe(false);

    await processCapture(deps(brain), { clientId: "w1", kind: "text", text: "can you talk me through my day" });
    expect(brain.calls.at(-1)!.coach).toBe("start");
  });

  it("reschedules an item to a new day, and Undo puts the old day back", async () => {
    const pack = await createItem(db, { type: "todo", title: "Pack for the trip", dueDate: "2026-12-03" });
    const brain = new FakeBrain(() => ({
      reply: "Moved packing to the 5th.", invalid: 0,
      actions: [{ tool: "update_item", input: { item_id: pack.id, action: "reschedule", rating: null, note: null, pause_reason: null, resume_on: null, resume_when_person: null, progress_add: null, progress_set: null, progress_stage: null, due_on: "2026-12-05" } }],
    }));
    const r = await processCapture(deps(brain), { clientId: "rs1", kind: "text", text: "the trip is on the 6th" });
    expect(r.cards[0]).toMatchObject({ kind: "updated", action: "reschedule" });
    expect((await getItem(db, pack.id))!.due_date).toBe("2026-12-05");
    expect(await undoCapture(db, r.captureId, "Asia/Kolkata", now())).toBe(true);
    expect((await getItem(db, pack.id))!.due_date).toBe("2026-12-03");

    const take = await createItem(db, { type: "reminder", title: "Take tissues for the trip", remindAt: "2026-12-03T03:30:00Z" });
    const brain2 = new FakeBrain(() => ({
      reply: "Moved.", invalid: 0,
      actions: [{ tool: "update_item", input: { item_id: take.id, action: "reschedule", rating: null, note: null, pause_reason: null, resume_on: null, resume_when_person: null, progress_add: null, progress_set: null, progress_stage: null, due_on: null, remind_at: "2026-12-05T20:00:00+05:30" } }],
    }));
    const r2 = await processCapture(deps(brain2), { clientId: "rs2", kind: "text", text: "trip is on the 6th morning" });
    expect(new Date((await getItem(db, take.id))!.remind_at!).toISOString()).toBe("2026-12-05T14:30:00.000Z");
    expect(await undoCapture(db, r2.captureId, "Asia/Kolkata", now())).toBe(true);
    expect(new Date((await getItem(db, take.id))!.remind_at!).toISOString()).toBe("2026-12-03T03:30:00.000Z");
  });

  it("moves the reminder with the day, and the day with the reminder", async () => {
    const move = (id: string, to: object) => new FakeBrain(() => ({
      reply: "Moved.", invalid: 0,
      actions: [{ tool: "update_item", input: { item_id: id, action: "reschedule", rating: null, note: null, pause_reason: null, resume_on: null, resume_when_person: null, progress_add: null, progress_set: null, progress_stage: null, due_on: null, ...to } }],
    }));
    const wash = await createItem(db, { type: "reminder", title: "Wash the curtains", dueDate: "2026-12-03", remindAt: "2026-12-03T13:30:00Z" });
    const r = await processCapture(deps(move(wash.id, { due_on: "2026-12-05" })), { clientId: "mv1", kind: "text", text: "move curtains to Saturday" });
    let now1 = (await getItem(db, wash.id))!;
    expect([now1.due_date, new Date(now1.remind_at!).toISOString()]).toEqual(["2026-12-05", "2026-12-05T13:30:00.000Z"]);
    expect(await undoCapture(db, r.captureId, "Asia/Kolkata", now())).toBe(true);
    now1 = (await getItem(db, wash.id))!;
    expect([now1.due_date, new Date(now1.remind_at!).toISOString()]).toEqual(["2026-12-03", "2026-12-03T13:30:00.000Z"]);

    // 00:30 on the 7th in India is still the 6th in UTC: the due day is the local one.
    await processCapture(deps(move(wash.id, { remind_at: "2026-12-07T00:30:00+05:30" })), { clientId: "mv2", kind: "text", text: "curtains just after midnight on the 7th" });
    now1 = (await getItem(db, wash.id))!;
    expect(now1.due_date).toBe("2026-12-07");
  });

  it("talks back without filing anything, and remembers the conversation and what's coming up", async () => {
    await createItem(db, { type: "event", title: "Quarterly review", eventStart: "2026-12-03T05:30:00Z" });
    const brain = new FakeBrain((i) => ({
      reply: i.text === "kal ka review ka darr lag raha hai" ? "Review kal 11 baje hai. Teen points likh lo aaj raat." : "Haan, wahi.",
      invalid: 0, actions: [],
    }));
    const r = await processCapture(deps(brain), { clientId: "t1", kind: "voice", text: "kal ka review ka darr lag raha hai" });
    expect(r.cards).toEqual([]);
    expect(r.reply).toContain("Review");
    expect(await listItems(db, { type: "moment" })).toHaveLength(0);
    expect(brain.calls[0].via).toBe("voice");
    expect(brain.calls[0].context!.upcoming.map((u) => u.title)).toEqual(["Quarterly review"]);
    expect(brain.calls[0].context!.upcoming[0].when).toContain("11:00");

    await processCapture(deps(brain), { clientId: "t2", kind: "text", text: "aur Friday?" });
    expect(brain.calls[1].context!.turns).toEqual([
      { said: "kal ka review ka darr lag raha hai", answered: "Review kal 11 baje hai. Teen points likh lo aaj raat." },
    ]);
  });

  it("says so when a reply claims a save and nothing changed", async () => {
    const brain = new FakeBrain((i) => ({ reply: i.text === "add these to my shelf please" ? "I've added those." : "Sounds lovely.", invalid: 0, actions: [] }));
    const r = await processCapture(deps(brain), { clientId: "n1", kind: "text", text: "add these to my shelf please" });
    expect(r.reply).toMatch(/^I've added those\.\n\n\(Nothing was saved/);
    const [row] = await db.query<{ flag: boolean }>(`select (result ->> 'falseClaim')::boolean as flag from captures where client_id = 'n1'`);
    expect(row!.flag).toBe(true);
    expect((await processCapture(deps(brain), { clientId: "n2", kind: "text", text: "walked by the lake today" })).reply).toBe("Sounds lovely.");
    expect(brain.calls[1].context!.turns).toEqual([{ said: "add these to my shelf please", answered: "I've added those.", unsaved: true }]);
  });

  it("lets only the app say what was saved, and says when something is missing", async () => {
    const book = (title: string) => ({ tool: "save_item" as const, input: { ...blank, type: "list_item" as const, list: "read", title } });
    const brain = new FakeBrain((i) => i.text === "first two books please"
      ? { reply: "I've added all three to Read. Start with Emma, it's short.", invalid: 0, actions: [book("Emma"), book("Kim")], report: { outcome: "saved", things: 2 } }
      : i.text === "now three more books" ? { reply: "I've added them.", invalid: 0, actions: [book("Walden")], report: { outcome: "saved", things: 3 }, check: { why: "short", retried: true, left: "short" } }
      : { reply: "Great shelf.", invalid: 0, actions: [], report: { outcome: "saved", things: 2 }, check: { why: "short", retried: true, left: "short" } });
    expect((await processCapture(deps(brain), { clientId: "a1", kind: "text", text: "first two books please" })).reply)
      .toBe("Start with Emma, it's short.\n\nAdded 2 things to Read.");
    expect((await processCapture(deps(brain), { clientId: "a2", kind: "text", text: "now three more books" })).reply)
      .toBe("I counted 3 things there and saved 1. Check the cards and send me what's missing.");
    expect((await processCapture(deps(brain), { clientId: "a3", kind: "text", text: "and the last shelf" })).reply).toMatch(/^Great shelf\.\n\n\(Nothing was saved/);
    // The app's words never come back as his own.
    expect(brain.calls[2].context!.turns.map((t) => t.answered)).toEqual(["Start with Emma, it's short.", ""]);
    const [row] = await db.query<{ left: string }>(`select result -> 'check' ->> 'left' as left from captures where client_id = 'a3'`);
    expect(row!.left).toBe("short");
  });

  it("remembers what was really saved, and that a written-out save wasn't one", async () => {
    await createItem(db, { type: "todo", title: "unrelated" });
    const ids = ["f1", "f2"];
    for (const id of ids) await db.query(`insert into captures (client_id, kind, text, status, reply, result) values ($1, 'text', $1, 'processed', $2, $3::jsonb)`, [
      id, 'On it.\n\n[filed: list_item "Dune" to read]',
      JSON.stringify({ cards: id === "f1" ? [] : [{ kind: "saved", item: { type: "list_item", title: "Dune" } }] }),
    ]);
    const brain = new FakeBrain(() => ({ reply: "ok", invalid: 0, actions: [] }));
    await processCapture(deps(brain), { clientId: "f3", kind: "text", text: "thanks a lot for that" });
    expect(brain.calls[0].context!.turns).toEqual(expect.arrayContaining([
      { said: "f1", answered: "On it.", unsaved: true },
      { said: "f2", answered: "On it.", saved: ['list_item "Dune"'] },
    ]));
  });

  it("grounds Magnus in what the person said about themselves and each pillar", async () => {
    const { saveProfile } = await import("./profile.js");
    await saveProfile(db, [
      { topic: "about", know: "Product manager in Gurgaon, lives with wife" },
      { topic: "wealth", now_text: "Switching jobs", matters: "Freedom to build", know: null },
    ]);
    const brain = new FakeBrain(() => ({ reply: "Let's think about it.", invalid: 0, actions: [] }));
    await processCapture(deps(brain), { clientId: "p1", kind: "text", text: "should I take the offer?" });
    const { describeContext } = await import("./chatContext.js");
    const text = describeContext(brain.calls[0].context!);
    expect(text).toContain("Product manager in Gurgaon");
    expect(text).toContain("Wealth: now: Switching jobs | what matters: Freedom to build");
  });
});
