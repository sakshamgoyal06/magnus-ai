import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Journaler, WeekInput, WeekOutput } from "../ai/journal.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { chatContext, describeContext } from "./chatContext.js";
import { closeDay } from "./closeDay.js";
import { createEntry, deleteAllJournal, deleteEntry, exportJournal, patterns } from "./journal.js";
import { addMoment } from "./moments.js";
import { createPerson } from "./people.js";
import { book, BookError, getTrip, hideTrip, listTrips, saveTrip, shelf, sundayOf, unhideTrip, weekToWrite, writeWeek } from "./weekBook.js";

// Made-up entries only.
const TZ = "Asia/Kolkata";
const SUN = "2026-12-20";
const at = (day: string, utc = "16:30") => new Date(`${day}T${utc}:00Z`); // 22:00 in India

let db: Db;
let mood: "low" | "good";
let people: string[];
let asked: WeekInput[];
let week: (i: WeekInput) => WeekOutput["week"];
const journaler: Journaler = {
  async structure() {
    return { structured: { mood, energy: "steady", feelings: [], themes: [], wins: [], struggles: [], gratitude: [], people, summary: "A day", reply: "Noted.", threads: [] }, model: "test" };
  },
  async weekBook(i) { asked.push(i); return { week: week(i), model: "claude-sonnet-test", usage: { input: 10, output: 5, cacheRead: 0 } }; },
};
const deps = (now: Date) => ({ db, journaler, transcriber: null, timeZone: TZ, now: () => now });
let n = 0;
const write = (day: string, text: string) => createEntry(deps(at(day)), { clientId: `week-${++n}-xxxx`, kind: "text", text, entryDate: day, capturedAt: at(day).toISOString() });
const moment = (day: string, text: string) => addMoment(db, { id: crypto.randomUUID(), text, at: at(day, "08:00").toISOString() });
const store = { put: async () => {}, sign: async (paths: string[]) => Object.fromEntries(paths.map((p) => [p, `https://pictures.test/${p}`])), remove: async () => {} };
const ctx = (now: Date) => ({ tz: TZ, now, photos: store as never });

beforeEach(async () => { db = await createTestDb(); mood = "good"; people = []; asked = []; week = () => ({ note: "A week with a lot of cooking in it.", lines: [], trip: null }); });
afterEach(async () => { await db.close(); });

describe("when the week is written", () => {
  it("waits for Sunday to be closed, however late", async () => {
    await write("2026-12-18", "made pasta from scratch");
    expect(sundayOf("2026-12-14")).toBe(SUN);
    expect(sundayOf(SUN)).toBe(SUN);
    await write("2026-12-19", "long walk by the lake");
    expect(await weekToWrite(db, at(SUN, "12:40"), TZ)).toBeNull(); // 18:10, still open
    await closeDay(deps(at(SUN, "17:30")), { day: SUN, clientId: "close-sunday", kind: "text", text: "slow sunday" });
    expect(await weekToWrite(db, at(SUN, "17:40"), TZ)).toBe(SUN);
    await writeWeek(db, journaler, SUN, ctx(at(SUN, "17:40")));
    expect(asked[0]).toMatchObject({ from: "2026-12-14", to: SUN });
    expect(asked[0]!.writing.map((w) => w.words)).toEqual(["made pasta from scratch", "long walk by the lake", "slow sunday"]);
    expect(await weekToWrite(db, at(SUN, "17:50"), TZ)).toBeNull();
    expect((await patterns(db, SUN)).weekly?.text).toContain("cooking");
  });

  it("is written once Monday starts when Sunday was never closed, and gives up on older weeks", async () => {
    await write("2026-12-18", "one");
    await write("2026-12-19", "two");
    expect(await weekToWrite(db, new Date("2026-12-20T20:30:00Z"), TZ)).toBeNull(); // 02:00 on Monday, still Sunday night
    expect(await weekToWrite(db, new Date("2026-12-20T23:00:00Z"), TZ)).toBe(SUN); // 04:30
    expect(await weekToWrite(db, at("2026-12-23"), TZ)).toBe(SUN);
    expect(await weekToWrite(db, at("2026-12-24"), TZ)).toBeNull();
  });

  it("needs more than one day, and tries again when Claude couldn't be reached", async () => {
    await write("2026-12-18", "one");
    expect(await weekToWrite(db, at("2026-12-21"), TZ)).toBeNull();
    await moment("2026-12-19", "chai on the roof");
    expect(await weekToWrite(db, at("2026-12-21"), TZ)).toBe(SUN);
    week = () => null;
    expect(await writeWeek(db, journaler, SUN, ctx(at("2026-12-21")))).toBe(false);
    expect(await weekToWrite(db, at("2026-12-21"), TZ)).toBe(SUN);
  });
});

describe("the page", () => {
  it("shows only lines that are really theirs, never from a heavy day, and drops one whose entry is deleted", async () => {
    const good = await write("2026-12-16", "Aaj paneer banaya. Best one yet!");
    mood = "low";
    await write("2026-12-17", "rough day, felt very alone");
    mood = "good";
    await write("2026-12-18", "beat my own time on the hill");
    week = (i) => ({
      note: "", trip: null,
      lines: [
        { ref: "E1", quote: "Best one yet" }, { ref: "E1", quote: "The paneer was amazing" }, { ref: "E2", quote: "felt very alone" }, { ref: "E9", quote: "x" },
        { ref: i.writing[2]!.ref, quote: "beat my own time on the hill" },
      ],
    });
    await writeWeek(db, journaler, SUN, ctx(at(SUN)));
    expect(asked[0]!.writing[1]!.low).toBe(true);
    let b = await book(db, "2026-12-14", SUN, ctx(at(SUN)));
    expect(b.note).toBeNull();
    expect(b.lines.map((l) => l.text)).toEqual(["Best one yet", "beat my own time on the hill"]);
    await deleteEntry(db, good.entry.id);
    b = await book(db, "2026-12-14", SUN, ctx(at(SUN)));
    expect(b.lines.map((l) => l.text)).toEqual(["beat my own time on the hill"]);
  });

  it("before it is written: a line a day, photos, people by one name, and what moved", async () => {
    await createPerson(db, { name: "Asha", aliases: ["Ashu"], relation: "sister" });
    people = ["Ashu", "Magnus"];
    await write("2026-12-16", "Dinner with Ashu. She laughed all evening.");
    people = ["asha"];
    await write("2026-12-17", "Called asha again");
    const m = (await moment("2026-12-17", "sunset from the terrace"))!;
    await moment("2026-12-16", "She laughed all evening.");
    await db.query(`update items set photos = array['u/items/a.jpg'] where id = $1`, [m.id]);
    await db.query(`insert into items (type, title, pillar, status, completed_at, source) values ('todo', 'Send the form', 'wealth', 'done', $1, 'app')`, [at("2026-12-17").toISOString()]);
    const [r] = await db.query<{ id: string }>(`insert into routines (title, part, time, days, minutes, pillar) values ('Gym', 'evening', '19:00', '{mon,tue}', 45, 'health') returning id`);
    await db.query(`insert into routine_log (routine_id, day, state) values ($1, '2026-12-15', 'done'), ($1, '2026-12-17', 'done'), ($1, '2026-12-18', 'skipped')`, [r!.id]);

    const b = await book(db, "2026-12-14", SUN, ctx(at(SUN)));
    // The moment with the same words as the entry is the same memory.
    expect(b.lines.map((l) => l.text)).toEqual(["Dinner with Ashu.", "Called asha again", "sunset from the terrace"]);
    expect(b.photos).toEqual([expect.objectContaining({ itemId: m.id, day: "2026-12-17", link: "https://pictures.test/u/items/a.jpg" })]);
    expect(b.people).toEqual([expect.objectContaining({ name: "Asha", days: 2 })]);
    expect(b.moved).toEqual([
      { pillar: "health", things: [expect.objectContaining({ title: "Gym", line: "2 days", days: ["2026-12-15", "2026-12-17"] })], more: 0 },
      { pillar: "wealth", things: [expect.objectContaining({ title: "Send the form" })], more: 0 },
    ]);
    expect(b.days.filter((d) => d.wrote).map((d) => d.day)).toEqual(["2026-12-16", "2026-12-17"]);
  });

  it("sends everything that moved, so the ones past the first six can be opened too", async () => {
    for (let i = 1; i <= 8; i++) await db.query(`insert into items (type, title, status, completed_at, source) values ('todo', $1, 'done', $2, 'app')`, [`Errand ${i}`, at("2026-12-17", `10:0${i}`).toISOString()]);
    const [m] = (await book(db, "2026-12-14", SUN, ctx(at(SUN)))).moved;
    expect(m).toMatchObject({ pillar: null, more: 2, rest: [{ title: "Errand 7" }, { title: "Errand 8" }] });
    expect(m!.things).toHaveLength(6);
    expect([...m!.things, ...m!.rest!].every((x) => x.itemId)).toBe(true);
  });

  it("the Journal opens on the last finished week, or this one so far", async () => {
    await write("2026-12-22", "new week");
    let s = await shelf(db, ctx(at("2026-12-23")));
    expect(s.latest).toMatchObject({ to: "2026-12-27", soFar: true });
    await write("2026-12-18", "the week before");
    s = await shelf(db, ctx(at("2026-12-23")));
    expect(s.latest).toMatchObject({ to: SUN, soFar: false });
    expect(s.weeks.map((w) => w.to)).toEqual(["2026-12-27", SUN]);
    await closeDay(deps(at("2026-12-27")), { day: "2026-12-27", clientId: "close-27-xx", kind: "text", mood: 1 });
    expect((await shelf(db, ctx(at("2026-12-27")))).latest).toMatchObject({ to: "2026-12-27", soFar: false });
  });
});

describe("trips", () => {
  const away = (from: string, to: string, place = "Goa") => () => ({ note: "", lines: [], trip: { place, from, to } });

  it("one Magnus read about gets a page, and grows when it carries on into the next week", async () => {
    await write("2026-12-18", "reached Goa");
    await write("2026-12-19", "beach all day");
    week = away("2026-12-18", "2026-12-25"); // past the week: cut to what was read
    await writeWeek(db, journaler, SUN, ctx(at(SUN)));
    expect(await listTrips(db)).toEqual([{ id: `week-${SUN}`, title: "Goa", from: "2026-12-18", to: SUN, by: "magnus" }]);
    await write("2026-12-21", "last swim");
    await write("2026-12-22", "flight home");
    week = away("2026-12-21", "2026-12-22");
    await writeWeek(db, journaler, "2026-12-27", ctx(at("2026-12-27")));
    expect(await listTrips(db)).toEqual([expect.objectContaining({ from: "2026-12-18", to: "2026-12-22" })]);
    const t = (await listTrips(db))[0]!;
    expect((await book(db, t.from, t.to, ctx(at("2026-12-27")))).days).toHaveLength(5);
  });

  it("removing one keeps it away for good, with an undo; one they changed isn't touched", async () => {
    week = away("2026-12-18", "2026-12-19");
    await writeWeek(db, journaler, SUN, ctx(at(SUN)));
    const id = `week-${SUN}`;
    await hideTrip(db, id);
    expect(await listTrips(db)).toEqual([]);
    await writeWeek(db, journaler, SUN, ctx(at(SUN)));
    expect(await listTrips(db)).toEqual([]);
    expect(await unhideTrip(db, id)).toMatchObject({ title: "Goa" });
    await saveTrip(db, { id, title: "Goa with friends", from: "2026-12-17", to: "2026-12-19" });
    await writeWeek(db, journaler, SUN, ctx(at(SUN)));
    expect(await getTrip(db, id)).toMatchObject({ title: "Goa with friends", from: "2026-12-17", by: "you" });
  });

  it("time in vacation mode is a trip too, and dates have to make sense", async () => {
    await db.query(`insert into modes (kind, starts_on, ends_on, place) values ('away', '2026-08-03', '2026-08-07', 'Coorg')`);
    expect(await listTrips(db)).toEqual([expect.objectContaining({ title: "Coorg", from: "2026-08-03", to: "2026-08-07", by: "mode" })]);
    await expect(saveTrip(db, { title: "x", from: "2026-12-10", to: "2026-12-09" })).rejects.toThrow(BookError);
    await expect(saveTrip(db, { title: "x", from: "2026-01-01", to: "2026-12-09" })).rejects.toThrow(BookError);
  });

  it("goes with the journal when it is deleted, and is in the export", async () => {
    week = away("2026-12-18", "2026-12-19");
    await writeWeek(db, journaler, SUN, ctx(at(SUN)));
    const out = await exportJournal(db);
    expect(out.weeks).toHaveLength(1);
    expect(out.trips).toHaveLength(1);
    await deleteAllJournal(db);
    expect(await listTrips(db)).toEqual([]);
    expect(await exportJournal(db)).toMatchObject({ weeks: [], trips: [] });
  });
});

describe("Magnus in Chat", () => {
  it("knows this week's moments, once each", async () => {
    const day = new Date().toISOString().slice(0, 10);
    await createEntry(deps(new Date()), { clientId: "chat-ctx-1", kind: "text", text: "Sunrise at the fort, then momos" });
    await addMoment(db, { id: crypto.randomUUID(), text: "sunrise at the fort" });
    await addMoment(db, { id: crypto.randomUUID(), text: "Found the old camera" });
    const text = describeContext(await chatContext(db, { today: day, timeZone: TZ }));
    expect(text).toContain("Moments they kept this week");
    expect(text).toContain("Found the old camera");
    expect(text).not.toContain("sunrise at the fort");
  });
});
