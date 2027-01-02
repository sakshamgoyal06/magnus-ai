import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainAction, BrainInput, BrainOutput, SaveItem, SetRoutine } from "../ai/brain.js";
import { parseToolCall } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { processCapture, undoCapture, type Card } from "./captures.js";
import { buildBrief, doneRecurring, localTime, nightlySweep, recurringFor, reopenRecurring, rollOver, setRepeat, stopRepeat, zonedInstant } from "./comebacks.js";
import { upsertGoal } from "./goals.js";
import { createItem, getItem, updateItem } from "./items.js";
import { createEntry } from "./journal.js";
import {
  applySuggestions, createRoutine, describeRhythm, freeTimeOn, letSlip, listRoutines, markRoutine, matchRoutine, rhythm, setDayTimes, stopRoutine, tickDay, todayRhythm, updateRoutine,
} from "./routines.js";

const TZ = "Asia/Kolkata";
/** Wed 23 Dec 2026, 06:00 IST: before anything starts. */
const now = new Date("2026-12-23T00:30:00Z");
const ctx = { tz: TZ, now };
const at = (iso: string | null) => (iso ? localTime(new Date(iso), TZ) : null);
let db: Db;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

const logs = (id: string) => db.query<{ day: string; state: string }>(`select day::text, state from routine_log where routine_id = $1 order by day`, [id]);

describe("routines", () => {
  it("each gets its own time in the part of the day they said, and rings through a repeating item", async () => {
    const gym = await createRoutine(db, { title: "Gym", part: "morning", minutes: 60 }, ctx);
    const write = await createRoutine(db, { title: "Creative work", part: "morning" }, ctx);
    const read = await createRoutine(db, { title: "Read", part: "evening" }, ctx);
    expect([gym.time, write.time, read.time]).toEqual(["07:00", "08:10", "19:10"]);
    const item = await getItem(db, gym.item_id!);
    expect(at(item!.remind_at)).toBe("07:00");
    expect((await recurringFor(db, gym.item_id!))!.rule).toMatchObject({ every: "day", time: "07:00" });
  });

  it("work hours are assumed until they say them, then replace the guess; things in the way move", async () => {
    expect((await rhythm(db, ctx)).assumedWork).toMatchObject({ time: "10:00", end: "19:00" });
    const read = await createRoutine(db, { title: "Read", part: "evening" }, ctx);
    const work = await createRoutine(db, { title: "Work", kind: "block", at: "13:00", minutes: 480 }, ctx);
    expect(work).toMatchObject({ link: "work", item_id: null, days: ["mon", "tue", "wed", "thu", "fri"] });
    const r = await rhythm(db, ctx);
    expect(r.assumedWork).toBeNull();
    // Work till nine leaves no evening, so the check offers the morning.
    expect(r.check.suggestions[0]).toMatchObject({ title: "Move Read to 07:00", patches: [{ id: read.id, part: "morning" }] });
  });

  it("3 times a week picks spread-out days", async () => {
    const r = await createRoutine(db, { title: "Gym", timesPerWeek: 3 }, ctx);
    expect(r.days.length).toBe(3);
  });

  it("old repeats join in; goal habits left at nine ask for a time, and confirming moves them", async () => {
    const goal = await upsertGoal(db, { pillar: "health", title: "Get fit" } as never);
    const habit = await createItem(db, { type: "todo", title: "Go to the gym", goalId: goal.id, pillar: "health" });
    await setRepeat(db, habit.id, { every: "weekday" }, TZ, now);
    const vit = await createItem(db, { type: "reminder", title: "Vitamins" });
    await setRepeat(db, vit.id, { every: "day", time: "08:00" }, TZ, now);
    const rent = await createItem(db, { type: "reminder", title: "Rent" });
    await setRepeat(db, rent.id, { every: "month", day_of_month: 1, time: "10:00" }, TZ, now);
    const rs = await listRoutines(db);
    expect(rs.map((r) => [r.title, r.time, r.needs_when, r.part])).toEqual([["Vitamins", "08:00", false, "morning"], ["Go to the gym", "09:00", true, "morning"]]);
    expect((await listRoutines(db)).length).toBe(2);
    const ok = await updateRoutine(db, rs[1]!.id, { part: "morning" }, ctx);
    // An hour of gym, after the vitamins at 8.
    expect(ok).toMatchObject({ needs_when: false, time: "08:15" });
    expect(at((await getItem(db, habit.id))!.remind_at)).toBe(ok!.time);
  });

  it("follows changes made on the item: a new time, a new name, a stopped repeat", async () => {
    const r = await createRoutine(db, { title: "Read", part: "evening" }, ctx);
    await setRepeat(db, r.item_id!, { every: "day", time: "22:15" }, TZ, now);
    await updateItem(db, r.item_id!, { title: "Read fiction" });
    expect((await listRoutines(db))[0]).toMatchObject({ title: "Read fiction", time: "22:15", at: "22:15", part: "night" });
    await stopRepeat(db, r.item_id!);
    expect(await listRoutines(db)).toEqual([]);
  });

  it("done, let slip and undone today; a late tick after midnight counts for the night before", async () => {
    const r = await createRoutine(db, { title: "Gym", part: "morning" }, ctx);
    await markRoutine(db, r.id, "done", ctx);
    expect((await getItem(db, r.item_id!))!.remind_at!.slice(0, 10)).toBe("2026-12-24");
    expect((await rhythm(db, ctx)).routines[0]!.doneToday).toBe("done");
    // Changing it after it's done doesn't bring it back today.
    await updateRoutine(db, r.id, { part: "evening" }, ctx);
    expect((await getItem(db, r.item_id!))!.remind_at! > "2026-12-24T00:00").toBe(true);
    await markRoutine(db, r.id, null, ctx);
    expect(at((await getItem(db, r.item_id!))!.remind_at)).toBe("19:10");
    expect((await getItem(db, r.item_id!))!.remind_at!.slice(0, 10)).toBe("2026-12-23");
    expect(await logs(r.id)).toEqual([]);
    expect(tickDay("2026-12-23T17:00:00Z", new Date("2026-12-23T19:00:00Z"), TZ)).toBe("2026-12-23");
    expect(tickDay("2026-12-23T17:00:00Z", new Date("2026-12-24T02:00:00Z"), TZ)).toBe("2026-12-24");
  });

  it("Done on the item counts once, and Undo takes the tick back", async () => {
    const r = await createRoutine(db, { title: "Gym", part: "morning" }, ctx);
    const id = r.item_id!;
    const before = (await getItem(db, id))!.remind_at;
    const first = await doneRecurring(db, id, now);
    expect((await doneRecurring(db, id, new Date(now.getTime() + 60_000)))!.remind_at).toBe(first!.remind_at);
    expect(await logs(r.id)).toEqual([{ day: "2026-12-23", state: "done" }]);
    expect((await reopenRecurring(db, id, now))!.remind_at).toBe(before);
    expect(await logs(r.id)).toEqual([]);
    // Cleared from the routines screen, it isn't done for today either.
    await markRoutine(db, r.id, "done", ctx);
    await markRoutine(db, r.id, null, ctx);
    expect((await getItem(db, id))!.completed_at).toBeNull();
  });

  it("ticked after midnight: counts for last night, tapping again changes nothing, tonight still rings", async () => {
    const r = await createRoutine(db, { title: "Read", at: "22:30" }, ctx);
    const id = r.item_id!;
    const late = new Date("2026-12-23T19:00:00Z"); // 00:30 on the 24th
    const tonight = zonedInstant("2026-12-24", "22:30", TZ).toISOString();
    for (const m of [0, 1]) expect((await doneRecurring(db, id, new Date(late.getTime() + m * 60_000)))!.remind_at).toBe(tonight);
    expect(await logs(r.id)).toEqual([{ day: "2026-12-23", state: "done" }]);
    expect((await reopenRecurring(db, id, late))!.remind_at).toBe(zonedInstant("2026-12-23", "22:30", TZ).toISOString());
    expect(await logs(r.id)).toEqual([]);
    await doneRecurring(db, id, late);
    await doneRecurring(db, id, new Date("2026-12-24T17:10:00Z"));
    expect(await logs(r.id)).toEqual([{ day: "2026-12-23", state: "done" }, { day: "2026-12-24", state: "done" }]);
  });

  it("a late one nobody ticked rings again the next night", async () => {
    const r = await createRoutine(db, { title: "Read", at: "22:30" }, ctx);
    await nightlySweep(db, "2026-12-23", TZ, new Date("2026-12-23T16:35:00Z"));
    expect(await rollOver(db, "2026-12-24", TZ)).toBe(1);
    const item = await getItem(db, r.item_id!);
    expect(new Date(item!.remind_at!).toISOString()).toBe(zonedInstant("2026-12-24", "22:30", TZ).toISOString());
  });

  it("writing in the journal ticks the journal routine", async () => {
    const r = await createRoutine(db, { title: "Journal every day on Magnus" }, ctx);
    expect(r).toMatchObject({ link: "journal", part: "evening", pillar: "wisdom" });
    expect((await getItem(db, r.item_id!))!.url).toBe("lifeos://journal");
    await createEntry({ db, journaler: { structure: async () => ({ structured: null, invalid: true }) } as never, transcriber: null, timeZone: TZ, now: () => now }, { clientId: "j1", kind: "text", text: "Good day", capturedAt: now.toISOString() });
    expect(await logs(r.id)).toEqual([{ day: "2026-12-23", state: "done" }]);
  });

  it("stopping closes the item and keeps the history", async () => {
    const r = await createRoutine(db, { title: "Gym" }, ctx);
    await markRoutine(db, r.id, "done", ctx);
    await stopRoutine(db, r.id);
    expect((await getItem(db, r.item_id!))!.status).toBe("dropped");
    expect((await logs(r.id)).length).toBe(1);
    expect(await listRoutines(db)).toEqual([]);
  });

  it("no ping: still on Today, marked quiet", async () => {
    const r = await createRoutine(db, { title: "Read", remind: false }, ctx);
    const item = await getItem(db, r.item_id!) as unknown as { quiet: boolean; remind_at: string };
    expect(item.quiet).toBe(true);
    expect(item.remind_at).toBeTruthy();
  });

  it("finds a routine by the way they say it", async () => {
    await createRoutine(db, { title: "Read 20 pages" }, ctx);
    await createRoutine(db, { title: "Gym" }, ctx);
    const rs = await listRoutines(db);
    expect(matchRoutine(rs, "reading")!.title).toBe("Read 20 pages");
    expect(matchRoutine(rs, "gym")!.title).toBe("Gym");
    expect(matchRoutine(rs, "swimming")).toBeNull();
  });
});

async function crowd() {
  await createRoutine(db, { title: "Gym", part: "morning", minutes: 90, priority: "must", pillar: "health" }, ctx);
  await createRoutine(db, { title: "Creative work", part: "morning", minutes: 75, pillar: "wisdom" }, ctx);
  await createRoutine(db, { title: "Read", part: "evening", minutes: 60, priority: "nice", pillar: "wisdom" }, ctx);
  await createRoutine(db, { title: "Learn Spanish", part: "evening", minutes: 45, priority: "nice", pillar: "wisdom" }, ctx);
}

describe("overseeing the week", () => {
  it("taking every suggestion leads to a week that fits", async () => {
    await crowd();
    const before = await rhythm(db, ctx);
    expect(before.check.level).toBe("over");
    const r = await applySuggestions(db, before.check.suggestions.map((s) => s.id), ctx);
    expect(r.applied.length).toBeGreaterThan(0);
    const after = await rhythm(db, ctx);
    expect(after.check.level).not.toBe("over");
    expect(after.routines.find((x) => x.title === "Gym")).toBeTruthy();
  });

  it("today counts events and to-dos, and letting go moves them to a roomier day", async () => {
    await crowd();
    const taxes = await createItem(db, { type: "todo", title: "Taxes", dueDate: "2026-12-23", fit: { minutes: 90 } as never });
    const t = await todayRhythm(db, ctx, [{ title: "Dinner", start: "2026-12-23T14:30:00Z", end: "2026-12-23T16:00:00Z" }]);
    expect(t.level).toBe("over");
    expect(t.slip.map((s) => s.title)).not.toContain("Gym");
    expect(t.blocks).toEqual([{ id: "work-hours", title: "Work", time: "10:00", end: "19:00", assumed: true }]);
    const read = t.routines.find((x) => x.title === "Read")!;
    const out = await letSlip(db, [{ kind: "routine", id: read.id }, { kind: "item", id: taxes.id }], ctx);
    expect(out.movedTo).toBe("2026-12-26"); // Saturday, no work
    expect((await todayRhythm(db, ctx)).routines.find((x) => x.id === read.id)!.state).toBe("skipped");
    expect((await buildBrief(db, "2026-12-24", TZ)).lines.some((l) => /too much|fit\b/.test(l))).toBe(true);
  });

  it("day times change in place", async () => {
    await setDayTimes(db, { wake: "05:30" });
    await setDayTimes(db, { shutdown: "23:00" });
    expect((await rhythm(db, ctx)).day).toMatchObject({ wake: "05:30", shutdown: "23:00", workStart: "10:00" });
    expect((await db.query(`select 1 from seasons`)).length).toBe(1);
  });

  it("a reminder with no time finds a free moment", async () => {
    await createRoutine(db, { title: "Gym", at: "07:00", minutes: 60 }, ctx);
    expect(localTime(await freeTimeOn(db, "2026-12-24", { title: "Write the plan", minutes: 30 }, ctx), TZ)).toBe("08:10");
    expect(localTime(await freeTimeOn(db, "2026-12-24", { title: "Order a gift", minutes: 10 }, ctx), TZ)).toBe("19:10");
  });

  it("Magnus gets the week in a few lines", async () => {
    await crowd();
    const s = await describeRhythm(db, ctx, { today: [] });
    expect(s).toContain("Gym: Every day, 07:00, 1h 30m, must");
    expect(s).toContain("a guess from setup");
    expect(s).toMatch(/mon OVER by/);
    expect(s).toContain("What would make it fit:");
    expect(s).toContain("Today, counting events and to-dos:");
  });
});

const blank: SaveItem = {
  type: "reminder", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null, event_start: null, event_end: null,
  person: null, place: null, notes: null, group: null, poem_seed: null, url: null, goal_id: null, fit: null, progress: null,
};
const set = (x: Partial<SetRoutine>) => parseToolCall("set_routine", { action: "create", ...x })!;
let sent: BrainInput[] = [];
let k = 0;
const say = (text: string, actions: BrainAction[], routineCard = true) => {
  const brain: Brain = { async process(i): Promise<BrainOutput> { sent.push(i); return { actions, reply: "Done.", invalid: 0, model: "claude-sonnet-5-6" }; } };
  return processCapture({ db, brain, transcriber: null, timeZone: TZ, now: () => now, organize: true, routineCard }, { clientId: `m${k++}`, kind: "text", text });
};

describe("telling Magnus", () => {
  beforeEach(() => { sent = []; });

  it("sets up a whole day, doesn't treat it as a task dump, and Undo takes it all back", async () => {
    const r = await say("I go to gym in the morning, do creative work in the morning, work in the afternoon and read a book in the evening", [
      set({ title: "Gym", part: "morning", minutes: 60 }), set({ title: "Creative work", part: "morning" }),
      set({ title: "Work", kind: "block", at: "13:00", minutes: 420, days: ["mon", "tue", "wed", "thu", "fri"] }), set({ title: "Read", part: "evening" }),
    ]);
    expect(sent[0]!.coach).toBeNull();
    expect(sent[0]!.rhythm).toContain("none yet");
    expect(r.cards.map((c) => (c as Extract<Card, { kind: "routine" }>).routine.title)).toEqual(["Gym", "Creative work", "Work", "Read"]);
    expect(await undoCapture(db, r.captureId, TZ, now)).toBe(true);
    expect(await listRoutines(db)).toEqual([]);
    expect((await db.query(`select 1 from items where deleted_at is null`)).length).toBe(0);
  });

  it("changing one keeps it one, and Undo puts it back; older apps see its item", async () => {
    await say("gym every morning", [set({ title: "Gym", part: "morning" })]);
    const again = await say("gym at 6:45 every day", [set({ title: "gym", at: "6:45" })]);
    expect(again.cards[0]).toMatchObject({ kind: "routine", action: "updated", routine: { time: "06:45" } });
    expect((await listRoutines(db)).length).toBe(1);
    await undoCapture(db, again.captureId, TZ, now);
    expect((await listRoutines(db))[0]!.time).toBe("07:00");
    const old = await say("stop gym every day", [set({ action: "stop", routine: "gym" })], false);
    expect(old.cards[0]).toMatchObject({ kind: "updated", action: "drop" });
    await undoCapture(db, old.captureId, TZ, now);
    expect((await listRoutines(db))[0]).toMatchObject({ title: "Gym", time: "07:00" });
  });

  it("says so when it tips the days over", async () => {
    await crowd();
    const r = await say("piano every day", [set({ title: "Piano", minutes: 60 })]);
    expect(r.reply).toContain("more than your days hold");
  });

  it("nine o'clock is never the default: guessed reminders and repeats go somewhere free", async () => {
    const guessed = await say("remind me to order a gift tomorrow", [{ tool: "save_item", input: { ...blank, title: "Order a gift", remind_at: "2026-12-24T09:00:00+05:30", when_guessed: true } }]);
    expect(at((guessed.cards[0] as { item: { remind_at: string } }).item.remind_at)).toBe("19:10");
    const said = await say("remind me at 9 tomorrow to call the bank", [{ tool: "save_item", input: { ...blank, title: "Call the bank", remind_at: "2026-12-24T09:00:00+05:30" } }]);
    expect(at((said.cards[0] as { item: { remind_at: string } }).item.remind_at)).toBe("09:00");
    const rep = await say("remind me to stretch daily", [{ tool: "save_item", input: { ...blank, title: "Stretch", repeat: { every: "day", on: null, time: null } } }]);
    expect(at((rep.cards[0] as { item: { remind_at: string } }).item.remind_at)).toBe("19:10");
  });
});
