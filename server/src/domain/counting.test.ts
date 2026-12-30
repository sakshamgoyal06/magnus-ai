import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Did, JournalInput, Journaler } from "../ai/journal.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { closeDay } from "./closeDay.js";
import { sure, type Countable } from "./counting.js";
import { createItem, getItem, logProgress } from "./items.js";
import { createEntry, deleteEntry, getEntry, retryUnread, uncount } from "./journal.js";
import { lockPath } from "./path.js";
import { createRoutine } from "./routines.js";
import { book } from "./weekBook.js";

// Made-up entries only.
const TZ = "Asia/Kolkata";
const DAY = "2026-12-23";
const NIGHT = new Date("2026-12-23T16:40:00Z"); // 22:10 in India

let db: Db;
let asked: JournalInput[];
let did: (i: JournalInput) => Did[];
let down: boolean;
const journaler: Journaler = {
  async structure(i) {
    asked.push(i);
    if (down) throw new Error("overloaded");
    return { structured: { mood: "good", energy: "steady", feelings: [], themes: [], wins: [], struggles: [], gratitude: [], people: [], summary: "A day", reply: "Good one.", threads: [], did: did(i) }, model: "test" };
  },
};
const deps = (now = NIGHT, counts = true) => ({ db, journaler, transcriber: null, timeZone: TZ, now: () => now, counts });
const ref = (i: JournalInput, title: string) => i.countable!.find((c) => c.title === title)!.ref;
const said = (title: string, quote: string, more: Partial<Did> = {}) => (i: JournalInput): Did[] => [{ ref: ref(i, title), quote, amount: null, reached: null, ...more }];
let n = 0;
const write = (text: string, d = deps()) => createEntry(d, { clientId: `count-${++n}-xxxx`, kind: "text", text });
const ctx = (now = NIGHT) => ({ tz: TZ, now });
const logged = () => db.query<{ day: string; state: string }>(`select day::text, state from routine_log order by day`);

const gym = () => createRoutine(db, { title: "Gym", at: "19:00", pillar: "health" }, ctx(new Date("2026-12-23T04:00:00Z")));
async function novel() {
  const b = await createItem(db, { type: "list_item", list: "read", title: "The Blue Umbrella", pillar: "wisdom", progress: { current: 40, total: 80, unit: "pages" }, source: "app" } as Parameters<typeof createItem>[1]);
  await db.query(`update items set updated_at = $2, status = 'doing' where id = $1`, [b.id, "2026-12-20T10:00:00Z"]);
  return b;
}

beforeEach(async () => { db = await createTestDb(); asked = []; did = () => []; down = false; });
afterEach(async () => { await db.close(); });

describe("which picks are sure enough", () => {
  const list: Countable[] = [
    { ref: "R1", kind: "routine", id: "a", itemId: null, title: "Gym", pillar: null, unit: null, current: null, total: null },
    { ref: "P1", kind: "progress", id: "b", itemId: "b", title: "A book", pillar: null, unit: "pages", current: 40, total: 80 },
  ];
  const pick = (d: Partial<Did>, words = "gym kiya, aur 20 pages padhe") => sure([{ ref: "R1", quote: "gym kiya", amount: null, reached: null, ...d }], list, words);

  it("needs something on the list and their own words for it", () => {
    expect(pick({})).toHaveLength(1);
    expect(pick({ ref: "R9" })).toEqual([]);
    expect(pick({ quote: "went to the gym" })).toEqual([]);
    expect(pick({ quote: "" })).toEqual([]);
    expect(pick({ quote: "gym ki" })).toEqual([]); // not half a word
  });

  it("works out pages from an amount or where they got to, and never past the end", () => {
    const p = (d: Partial<Did>) => pick({ ref: "P1", quote: "20 pages padhe", ...d })[0]?.amount;
    expect(p({ amount: 20 })).toBe(20);
    expect(p({ reached: 55 })).toBe(15);
    expect(p({})).toBeUndefined();
    expect(p({ amount: 400 })).toBeUndefined();
    expect(p({ reached: 30 })).toBeUndefined();
  });
});

describe("counting what an entry says", () => {
  it("ticks the routine, moves the reminder on, and Undo puts both back", async () => {
    const r = await gym();
    const before = await getItem(db, r.item_id!);
    did = said("Gym", "gym kiya");
    const v = await write("gym kiya, thak gaya");
    expect(v.counted).toEqual([expect.objectContaining({ kind: "routine", title: "Gym", itemId: r.item_id })]);
    expect(await logged()).toEqual([{ day: DAY, state: "done" }]);
    expect(new Date((await getItem(db, r.item_id!))!.remind_at!).toISOString()).toBe("2026-12-24T13:30:00.000Z");

    const after = await uncount(db, v.entry.id, v.counted[0]!.id, ctx());
    expect(after!.counted[0]!.undone).toBe(true);
    expect(await logged()).toEqual([]);
    const item = (await getItem(db, r.item_id!))!;
    expect(item.remind_at).toEqual(before!.remind_at);
    expect(item.completed_at).toBeNull();
    // A second tap changes nothing.
    await uncount(db, v.entry.id, null, ctx());
    expect(await logged()).toEqual([]);
  });

  it("after midnight it still counts for the day being closed, and tonight's is still to come", async () => {
    const r = await gym();
    did = said("Gym", "went to the gym");
    const late = new Date("2026-12-23T19:10:00Z"); // 00:40 on the 24th
    const c = await closeDay(deps(late), { day: DAY, clientId: "close-late-1", kind: "text", text: "went to the gym and slept late" });
    expect(c.counted).toHaveLength(1);
    expect(await logged()).toEqual([{ day: DAY, state: "done" }]);
    expect(new Date((await getItem(db, r.item_id!))!.remind_at!).toISOString()).toBe("2026-12-24T13:30:00.000Z");
    // The same close sent again: same answer, nothing counted twice.
    expect((await closeDay(deps(late), { day: DAY, clientId: "close-late-1", kind: "text", text: "went to the gym and slept late" })).counted).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it("moves a book on, and leaves it out when it was already moved that day", async () => {
    const b = await novel();
    did = said("The Blue Umbrella", "read 20 pages", { amount: 20 });
    const v = await write("read 20 pages before bed");
    expect(v.counted[0]).toMatchObject({ kind: "progress", line: "20 pages" });
    expect((await getItem(db, b.id))!.progress).toMatchObject({ current: 60, total: 80 });
    did = () => [];
    await write("still thinking about it");
    expect(asked[1]!.countable!.some((c) => c.title === "The Blue Umbrella")).toBe(false);
    await uncount(db, v.entry.id, null, ctx());
    expect((await getItem(db, b.id))!.progress).toMatchObject({ current: 40, total: 80, unit: "pages" });
  });

  it("Undo keeps pages they added by hand since", async () => {
    const b = await novel();
    did = said("The Blue Umbrella", "finished it", { reached: 80 });
    const v = await write("finished it, what a book");
    expect((await getItem(db, b.id))!.status).toBe("done");
    await uncount(db, v.entry.id, null, ctx());
    const back = (await getItem(db, b.id))!;
    expect(back).toMatchObject({ status: "doing", completed_at: null, progress: { current: 40 } });
    await logProgress(db, b.id, { add: 5 });
    await uncount(db, v.entry.id, null, ctx());
    expect((await getItem(db, b.id))!.progress!.current).toBe(45);
  });

  it("does a to-do that was due, and deleting the entry takes it back", async () => {
    const x = await createItem(db, { type: "todo", title: "Call the bank", dueDate: DAY, source: "app" } as Parameters<typeof createItem>[1]);
    await db.query(`update items set created_at = '2026-12-22T10:00:00Z'`);
    did = said("Call the bank", "called the bank");
    const v = await write("called the bank finally");
    expect((await getItem(db, x.id))!.status).toBe("done");
    await deleteEntry(db, v.entry.id, ctx());
    expect(await getItem(db, x.id)).toMatchObject({ status: "active", completed_at: null });
  });

  it("counts nothing for an app that can't show it, and nothing already ticked is offered", async () => {
    await gym();
    did = () => [{ ref: "R1", quote: "gym kiya", amount: null, reached: null }];
    const v = await write("gym kiya", deps(NIGHT, false));
    expect(v.counted).toEqual([]);
    expect(await logged()).toEqual([]);
    did = said("Gym", "gym kiya");
    await write("gym kiya");
    did = () => [];
    await write("again, gym kiya");
    expect(asked[2]!.countable!.some((c) => c.title === "Gym")).toBe(false);
  });

  it("an entry read later, when Claude was down, counts for the day it was written", async () => {
    await gym();
    down = true;
    const now = new Date();
    const v = await write("gym kiya", deps(now));
    expect(v.entry.status).toBe("failed");
    down = false;
    did = said("Gym", "gym kiya");
    // The hourly job has no app to ask; the entry remembers that it may count.
    expect(await retryUnread({ ...deps(now), counts: undefined })).toBe(1);
    expect((await getEntry(db, v.entry.id))!.structured!.counted).toHaveLength(1);
    expect((await logged())[0]!.day).toBe(v.entry.entry_date);
  });

  it("a goal's daily step moves the goal on, and Undo takes that back too", async () => {
    const day0 = ctx(new Date("2026-12-23T04:00:00Z"));
    const p = await lockPath(db, {
      lockKey: "lock-1", goal: { pillar: "wisdom", title: "Finish the novel", due: "2027-02-20" },
      milestones: [{ title: "Part one", sessions: 10, steps: [{ title: "Write one page", minutes: 20, times: 1 }, { title: "Write two pages", minutes: 30, times: 9 }] }],
      days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], minutes: 20, at: "20:00",
    } as never, day0);
    const steps = () => db.query<{ title: string; day: string }>(`select title, day::text from path_log`);
    did = said("Write one page", "wrote one page");
    const v = await write("wrote one page of the novel tonight");
    expect(v.counted).toEqual([expect.objectContaining({ title: "Write one page", itemId: p.itemId })]);
    expect(await steps()).toEqual([{ title: "Write one page", day: DAY }]);
    expect((await getItem(db, p.itemId!))!.title).toBe("Write two pages");
    const b = await book(db, DAY, DAY, { tz: TZ, photos: null });
    expect(b.moved).toEqual([{ pillar: "wisdom", things: [expect.objectContaining({ title: "Finish the novel", line: "1 step", goalId: p.goal.id })], more: 0 }]);
    await uncount(db, v.entry.id, null, ctx());
    expect(await steps()).toEqual([]);
    expect((await getItem(db, p.itemId!))!.title).toBe("Write one page");
  });
});
