import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DayReviewInput, JournalInput, Journaler } from "../ai/journal.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { closeDay, eveningNudge, getClosing, listClosings, setEveningNudge } from "./closeDay.js";
import { askAbout, closingDay, dayFacts, describeFacts, openOn } from "./dayReview.js";
import { doneForToday, doneRecurring, reopenRecurring } from "./comebacks.js";
import { createRoutine } from "./routines.js";
import { localDate } from "./time.js";
import { changeStatus, createItem } from "./items.js";
import { createEntry, deleteEntry, retryUnread } from "./journal.js";

const TZ = "Asia/Kolkata";
const DAY = "2026-12-23";
const NIGHT = new Date("2026-12-23T16:40:00Z"); // 22:10 in India

let db: Db;
let read: JournalInput[];
let reviewed: DayReviewInput[];
let down: boolean;
const journaler: Journaler = {
  async structure(i) {
    read.push(i);
    if (down) throw new Error("overloaded");
    return {
      structured: { mood: "low", energy: "drained", feelings: [], themes: [], wins: [], struggles: [], gratitude: [], people: [], summary: "Long day", reply: "Long one, and you still shipped it.", threads: [] },
      model: "test",
    };
  },
  async dayReview(i) { reviewed.push(i); if (down) throw new Error("overloaded"); return { text: "A steady day.", model: "test" }; },
};
const deps = (now = NIGHT) => ({ db, journaler, transcriber: null, timeZone: TZ, now: () => now });

async function spend(amount: number, at: string, merchant = "Blue Tokai", category = "eating_out") {
  await db.query(`insert into spends (source, direction, amount, merchant, category, spent_at) values ('chat', 'debit', $1, $2, $3, $4)`, [amount, merchant, category, at]);
}
async function finished(title: string, at: string) {
  const i = await createItem(db, { type: "todo", title, source: "app" } as Parameters<typeof createItem>[1]);
  await changeStatus(db, i.id, { action: "done" });
  await db.query(`update items set completed_at = $2 where id = $1`, [i.id, at]);
}
async function health(day: string) {
  await db.query(`insert into health_summaries (summary, fetched_at) values ($1::jsonb, now())`, [JSON.stringify({
    version: 1, today: day, targets: { steps: 9000 },
    days: [{ date: day, score: 71, onTrack: true, flag: "partial", readings: { steps: 8200 }, food: { calories: 1500, proteinG: 90 }, workouts: [{ title: "Push day", durationMin: 50 }], checks: [{ label: "Water", met: false }] }],
  })]);
}

beforeEach(async () => { db = await createTestDb(); read = []; reviewed = []; down = false; });
afterEach(async () => { await db.close(); });

describe("the day looked back on", () => {
  it("runs until 4 in the morning", () => {
    expect(closingDay(NIGHT, TZ)).toBe(DAY);
    expect(closingDay(new Date("2026-12-23T19:30:00Z"), TZ)).toBe(DAY); // 01:00 on the 24th
    expect(closingDay(new Date("2026-12-23T22:31:00Z"), TZ)).toBe("2026-12-24"); // 04:01
  });

  it("gathers what got done, the health app and the day's spends", async () => {
    await finished("Send the deck", "2026-12-23T08:00:00Z");
    await finished("Late one", "2026-12-23T19:00:00Z"); // 00:30, still tonight
    await finished("Yesterday's", "2026-12-22T08:00:00Z");
    await health(DAY);
    await spend(280, "2026-12-23T06:00:00Z");
    await spend(5000, "2026-12-23T07:00:00Z", "Self", "transfers");
    await spend(900, "2026-12-22T07:00:00Z");
    const f = await dayFacts(db, DAY, TZ);
    expect(f.done.map((d) => d.title)).toEqual(["Send the deck", "Late one"]);
    expect(f.health).toMatchObject({ score: 71, steps: 8200, stepsTarget: 9000, trained: ["Push day, 50 min"], missed: ["Water"] });
    // Moving your own money isn't spending; too few days yet to call anything usual.
    expect(f.money).toMatchObject({ spent: 280, count: 1, usualDay: null });
    const lines = describeFacts(f, ["Dinner with Aman"])!;
    expect(lines).toContain("Got done (2): Send the deck; Late one");
    expect(lines).toContain("8200 steps of 9000");
    expect(lines).toContain("Dinner with Aman");
    expect(askAbout(f)).toContain("trained");
  });

  it("a usual day is the middle one, so rent doesn't move it", async () => {
    for (let i = 1; i <= 20; i++) await spend(i === 3 ? 40000 : 400, new Date(NIGHT.getTime() - i * 86_400_000 - 6 * 3_600_000).toISOString());
    expect((await dayFacts(db, DAY, TZ)).money).toMatchObject({ spent: 0, usualDay: 400 });
  });

  it("knows nothing on an empty day, without failing", async () => {
    const f = await dayFacts(db, DAY, TZ);
    expect(f).toMatchObject({ done: [], health: null, money: null, entries: [] });
    expect(describeFacts(f)).toBeNull();
    expect(askAbout(f)).toBe("What was today about?");
  });
});

describe("closing the day", () => {
  it("keeps the words as an entry, with the mood they tapped, and the reply as the review", async () => {
    await finished("Send the deck", "2026-12-23T08:00:00Z");
    const c = await closeDay(deps(), { day: DAY, clientId: "close-0001", kind: "text", text: "bahut lamba din tha", mood: 1, energy: -1 });
    expect(c).toMatchObject({ mood: 1, energy: -1, review: "Long one, and you still shipped it.", by: "magnus", digest: { done: 1 } });
    expect(read[0]).toMatchObject({ closing: true, ratedMood: 1 });
    expect(read[0]!.facts).toContain("Send the deck");
    const [e] = await db.query<{ mood: number; energy: number; original_text: string }>(`select mood, energy, original_text from journal_entries`);
    expect(e).toEqual({ mood: 1, energy: -1, original_text: "bahut lamba din tha" });
    // A retry is the same close.
    await closeDay(deps(), { day: DAY, clientId: "close-0001", kind: "text", text: "bahut lamba din tha", mood: 1 });
    expect(read).toHaveLength(1);
  });

  it("after midnight it still closes the day before", async () => {
    const late = new Date("2026-12-23T19:10:00Z"); // 00:40 on the 24th
    await closeDay(deps(late), { day: closingDay(late, TZ), clientId: "close-late", kind: "text", text: "late night" });
    const [e] = await db.query<{ entry_date: string }>(`select entry_date from journal_entries`);
    expect(e!.entry_date).toBe(DAY);
    expect((await getClosing(db, DAY))?.day).toBe(DAY);
  });

  it("with only a mood, Magnus reviews from what's known and what was written earlier", async () => {
    await createEntry(deps(), { clientId: "earlier-01", kind: "text", text: "morning note" });
    const c = await closeDay(deps(), { day: DAY, clientId: "close-mood", kind: "text", mood: -2 });
    expect(c).toMatchObject({ review: "A steady day.", mood: -2 });
    expect(reviewed[0]).toMatchObject({ mood: -2, entries: ["Long day"] });
  });

  it("closes without Claude, keeps the words, and gets the real review later", async () => {
    await finished("Send the deck", "2026-12-23T08:00:00Z");
    down = true;
    const c = await closeDay(deps(new Date()), { day: DAY, clientId: "close-down", kind: "text", text: "hard day", mood: -1 });
    expect(c).toMatchObject({ by: "code", mood: -1 });
    expect(c.review).toContain("1 thing done");
    down = false;
    expect(await retryUnread(deps(new Date()))).toBe(1);
    expect(await getClosing(db, DAY)).toMatchObject({ by: "magnus", review: "Long one, and you still shipped it.", mood: -1 });
  });

  it("at the AI limit it still closes and saves the words, with no call", async () => {
    const c = await closeDay({ ...deps(), allowAi: async () => false }, { day: DAY, clientId: "close-limit", kind: "text", text: "hello" });
    expect(c.by).toBe("code");
    expect(read).toHaveLength(0);
    expect(await db.query(`select 1 from journal_entries where status = 'failed' and original_text = 'hello'`)).toHaveLength(1);
  });

  it("undoing the entry opens the day again", async () => {
    const c = await closeDay(deps(), { day: DAY, clientId: "close-undo", kind: "text", text: "oops" });
    expect(await listClosings(db)).toHaveLength(1);
    await deleteEntry(db, c.entryId!);
    expect(await listClosings(db)).toHaveLength(0);
  });

  it("nudges at 22:00 until told otherwise", async () => {
    expect(await eveningNudge(db)).toEqual({ on: true, time: "22:00" });
    await setEveningNudge(db, { on: true, time: "23:15" });
    expect(await eveningNudge(db)).toEqual({ on: true, time: "23:15" });
  });
});

describe("an entry's reply", () => {
  it("sees the day's facts and earlier entries, not itself", async () => {
    await finished("Send the deck", "2026-12-23T08:00:00Z");
    await createEntry(deps(), { clientId: "note-00001", kind: "text", text: "first" });
    await createEntry(deps(), { clientId: "note-00002", kind: "text", text: "second" });
    expect(read[0]!.earlier).toEqual([]);
    expect(read[1]!.earlier).toEqual(["Long day"]);
    expect(read[1]!.facts).toContain("Send the deck");
  });
});

describe("closing yesterday after today has started", () => {
  const MORNING = new Date("2026-12-23T23:00:00Z"); // 04:30 on the 24th
  const NINE = "2026-12-24T03:30:00.000Z";
  const setup = async () => {
    const r = await createRoutine(db, { title: "Write a line", at: "09:00" }, { tz: TZ, now: new Date("2026-12-23T02:00:00Z") });
    await db.query(`update routines set created_at = '2026-12-22T02:00:00Z'`);
    // The night sweep has moved it to the 24th by then.
    await db.query(`update items set remind_at = $2 where id = $1`, [r.item_id, NINE]);
    return r;
  };
  const log = (id: string) => db.query<{ day: string; state: string }>(`select day::text, state from routine_log where routine_id = $1 order by day`, [id]);

  it("offers that day's routine, not what is due today", async () => {
    const r = await setup();
    await createItem(db, { type: "todo", title: "Yesterday's", source: "app", dueDate: DAY });
    await createItem(db, { type: "todo", title: "Today's", source: "app", dueDate: "2026-12-24" });
    expect((await openOn(db, DAY, TZ)).map((i) => i.title).sort()).toEqual(["Write a line", "Yesterday's"]);
    await doneRecurring(db, r.item_id!, MORNING, DAY);
    expect((await openOn(db, DAY, TZ)).map((i) => i.title)).toEqual(["Yesterday's"]);
  });

  it("a tick counts for yesterday, and today's is still to do", async () => {
    const r = await setup();
    const item = await doneRecurring(db, r.item_id!, MORNING, DAY);
    expect(new Date(item!.remind_at!).toISOString()).toBe(NINE);
    expect(doneForToday(item!, MORNING, TZ)).toBe(false);
    expect(await log(r.id)).toEqual([{ day: DAY, state: "done" }]);
    // Sent twice, nothing more happens.
    await doneRecurring(db, r.item_id!, MORNING, DAY);
    expect(await log(r.id)).toHaveLength(1);
    expect((await dayFacts(db, DAY, TZ)).done.map((d) => d.title)).toEqual(["Write a line"]);
    expect((await dayFacts(db, "2026-12-24", TZ)).done).toEqual([]);

    // Done again later that morning: each day has its own.
    const again = await doneRecurring(db, r.item_id!, new Date("2026-12-24T04:00:00Z"));
    expect(new Date(again!.remind_at!).toISOString()).toBe("2026-12-25T03:30:00.000Z");
    expect((await log(r.id)).map((l) => l.day)).toEqual([DAY, "2026-12-24"]);
    expect((await dayFacts(db, DAY, TZ)).done).toHaveLength(1);
    expect((await dayFacts(db, "2026-12-24", TZ)).done).toHaveLength(1);
  });

  it("Undo takes yesterday's tick back and leaves today's reminder", async () => {
    const r = await setup();
    await doneRecurring(db, r.item_id!, MORNING, DAY);
    const item = await reopenRecurring(db, r.item_id!, MORNING, DAY);
    expect(await log(r.id)).toEqual([]);
    expect(item!.completed_at).toBeNull();
    expect(new Date(item!.remind_at!).toISOString()).toBe(NINE);
  });

  it("a routine still waiting on yesterday's time moves on to today", async () => {
    const r = await setup();
    await db.query(`update items set remind_at = '2026-12-23T03:30:00Z' where id = $1`, [r.item_id]);
    const item = await doneRecurring(db, r.item_id!, MORNING, DAY);
    expect(new Date(item!.remind_at!).toISOString()).toBe(NINE);
    expect(doneForToday(item!, MORNING, TZ)).toBe(false);
  });

  it("a plain to-do is done on yesterday too", async () => {
    const past = localDate(new Date(Date.now() - 86_400_000), TZ);
    const i = await createItem(db, { type: "todo", title: "Send it", source: "app", dueDate: past });
    await changeStatus(db, i.id, { action: "done", day: past });
    expect((await dayFacts(db, past, TZ)).done.map((d) => d.title)).toEqual(["Send it"]);
  });
});
