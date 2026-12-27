import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { buildBrief, planDay, setRepeat, zonedInstant } from "./comebacks.js";
import { reviewDue } from "./goalReview.js";
import { changeStatus, createItem, getItem } from "./items.js";
import { activeMode, describeMode, endMode, heldBack, ModeError, nextMode, previewMode, restoreMode, startMode, type Holdable } from "./modes.js";
import { runResumeTriggers } from "./resume.js";
import { createRoutine, rhythm, todayRhythm } from "./routines.js";
import { buildToday } from "./today.js";

let db: Db;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

describe("life modes", () => {
  it("crunch pauses Wisdom and Joy todos and resumes them when it expires", async () => {
    const read = await createItem(db, { type: "todo", title: "Read 20 pages", pillar: "wisdom" });
    const ship = await createItem(db, { type: "todo", title: "Ship upload", pillar: "wealth" });
    const { mode, pausedIds } = await startMode(db, "2026-12-03", "crunch", { endsOn: "2026-12-05" });
    expect(pausedIds).toEqual([read.id]);
    expect((await getItem(db, read.id))!.pause_reason).toBe("mode");
    expect((await getItem(db, ship.id))!.status).toBe("active");
    expect((await activeMode(db, "2026-12-04"))!.id).toBe(mode.id);

    const resumed = await runResumeTriggers(db, "2026-12-06");
    expect(resumed).toContain(read.id);
    expect((await getItem(db, read.id))!.status).toBe("active");
    expect(await activeMode(db, "2026-12-06")).toBeNull();
  });

  it("one mode at a time: a new one replaces the old", async () => {
    const first = await startMode(db, "2026-12-03", "sick");
    const second = await startMode(db, "2026-12-03", "away", { endsOn: "2026-12-07", place: "Goa" });
    expect(second.replaced!.id).toBe(first.mode.id);
    expect((await activeMode(db, "2026-12-03"))!.kind).toBe("away");
  });

  it("ending early brings items back", async () => {
    const gym = await createItem(db, { type: "todo", title: "Gym", pillar: "health" });
    const { mode } = await startMode(db, "2026-12-03", "sick");
    await endMode(db, mode.id, "2026-12-03");
    expect((await getItem(db, gym.id))!.status).toBe("active");
  });

  it("caps minimum viable day at 4 weeks in a row", async () => {
    for (let d = 1; d <= 28; d++) {
      const day = new Date(Date.UTC(2026, 10, d)).toISOString().slice(0, 10);
      await db.query(`insert into modes (kind, starts_on, ends_on) values ('mvd', $1, $1)`, [day]);
    }
    await expect(startMode(db, "2026-11-29", "mvd")).rejects.toBeInstanceOf(ModeError);
  });

  it("date triggers resume paused items", async () => {
    const it = await createItem(db, { type: "list_item", list: "songs", title: "Wicked Game" });
    await changeStatus(db, it.id, { action: "pause", reason: "no_time", resume: { kind: "date", on: "2027-01-15" } });
    expect(await runResumeTriggers(db, "2027-01-14")).toEqual([]);
    expect(await runResumeTriggers(db, "2027-01-15")).toEqual([it.id]);
  });
});

const tz = "Asia/Kolkata";
const at = (day: string, time: string) => zonedInstant(day, time, tz);
const all = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

describe("what a mode pauses", () => {
  const thing = (o: Partial<Holdable>): Holdable => ({ id: "x", type: "todo", title: "Thing", pillar: null, list: null, due_date: null, remind_at: null, url: null, rule: null, guessed: false, ...o });
  const daily = { every: "day" as const, time: "09:00" };
  const on = (kind: "away" | "sick", o: Partial<Holdable>) => heldBack(kind, thing(o), "2026-12-10", "2026-12-14");

  it("vacation: routines, chores and work wait; real dates, timed reminders and joy don't", () => {
    expect(on("away", { title: "Gym", pillar: "health", rule: daily })).toBe(true);
    expect(on("away", { type: "shopping", title: "Milk" })).toBe(true);
    expect(on("away", { title: "Portfolio", pillar: "wealth" })).toBe(true);
    expect(on("away", { title: "Send the deck", pillar: "wealth", due_date: "2026-12-12" })).toBe(false);
    expect(on("away", { title: "Send the deck", pillar: "wealth", due_date: "2026-12-12", guessed: true })).toBe(true);
    expect(on("away", { type: "reminder", title: "Call Aman", remind_at: "2026-12-12T10:00:00Z" })).toBe(false);
    expect(on("away", { title: "Plan the beach day", pillar: "joy" })).toBe(false);
  });

  it("medicines, doctors, bills, the journal, monthly things and reminders they asked for go on in every mode", () => {
    for (const kind of ["away", "sick"] as const) {
      expect(on(kind, { title: "Take vitamin D", pillar: "health", rule: daily })).toBe(false);
      expect(on(kind, { title: "दवाई लेनी है", pillar: "health", rule: daily })).toBe(false);
      expect(on(kind, { title: "Book the doctor", pillar: "health" })).toBe(false);
      expect(on(kind, { title: "Pay the card bill", pillar: "wealth" })).toBe(false);
      expect(on(kind, { title: "Journal", pillar: "wisdom", rule: daily })).toBe(false);
      expect(on(kind, { title: "Review investments", pillar: "wealth", rule: { every: "month", day_of_month: 12, time: "10:00" } })).toBe(false);
      expect(on(kind, { type: "reminder", title: "Water the plants", rule: daily })).toBe(false);
    }
  });
});

describe("vacation and sick with the rest of LifeOS", () => {
  const D = "2026-12-10"; // a Thursday
  const ctx = (day = D, time = "10:00") => ({ tz, now: at(day, time) });

  it("pauses routines, frees the day, and brings them back at their next time with no misses", async () => {
    const gym = await createRoutine(db, { title: "Gym", at: "07:00", days: all, pillar: "health" }, ctx("2026-12-01"));
    await createRoutine(db, { title: "Work", kind: "block", at: "10:00", minutes: 480, days: all }, ctx("2026-12-01"));
    await db.query(`update routines set created_at = $1`, [at("2026-12-01", "08:00").toISOString()]);
    await db.query(`update items set remind_at = $2 where id = $1`, [gym.item_id, at(D, "07:00").toISOString()]);
    const { mode, pausedIds } = await startMode(db, D, "away", { endsOn: "2026-12-14" });
    expect(pausedIds).toEqual([gym.item_id]);

    const t = await todayRhythm(db, ctx("2026-12-11"));
    expect(t.routines).toEqual([]);
    expect(t.blocks).toEqual([]);
    expect((await rhythm(db, ctx("2026-12-11"))).routines.find((r) => r.id === gym.id)!.paused).toBe(true);

    expect(await runResumeTriggers(db, "2026-12-15")).toEqual([gym.item_id]);
    const back = (await getItem(db, gym.item_id!))!;
    expect(back.status).toBe("active");
    expect(new Date(back.remind_at!).toISOString()).toBe(at("2026-12-15", "07:00").toISOString());
    const strip = (await rhythm(db, ctx("2026-12-15"))).routines.find((r) => r.id === gym.id)!.strip; // 8th to 14th
    expect(strip).toEqual(["missed", "missed", "off", "off", "off", "off", "off"]);
    expect((await activeMode(db, "2026-12-15"))).toBeNull();
    expect(mode.kind).toBe("away");
  });

  it("a routine done anyway on vacation stays paused", async () => {
    const gym = await createRoutine(db, { title: "Gym", at: "07:00", days: all, pillar: "health" }, ctx());
    await startMode(db, D, "away");
    await changeStatus(db, gym.item_id!, { action: "done" });
    expect((await getItem(db, gym.item_id!))!.status).toBe("paused");
  });

  it("starts on its day when planned, and replaces its own dates", async () => {
    const milk = await createItem(db, { type: "shopping", title: "Milk" });
    const first = await startMode(db, D, "away", { startsOn: "2026-12-12", endsOn: "2026-12-14" });
    expect(first.pausedIds).toEqual([milk.id]); // what it will pause
    const second = await startMode(db, D, "away", { startsOn: "2026-12-13", endsOn: "2026-12-16", place: "Goa" });
    expect(second.cancelled.map((m) => m.id)).toEqual([first.mode.id]);
    expect((await nextMode(db, D))!.id).toBe(second.mode.id);
    expect(describeMode(null, second.mode)).toBe("Planned: Vacation in Goa, 2026-12-13 to 2026-12-16.");
    // Falling sick before it doesn't cancel the trip.
    await startMode(db, D, "sick", { endsOn: "2026-12-14" });
    expect((await getItem(db, milk.id))!.status).toBe("active");
    expect((await activeMode(db, "2026-12-12"))!.kind).toBe("sick");
    await runResumeTriggers(db, "2026-12-13");
    expect((await activeMode(db, "2026-12-13"))!.kind).toBe("away");
    expect((await getItem(db, milk.id))!.status).toBe("paused");
    expect(await db.query(`select id from modes where ended_at is null`)).toHaveLength(1);
    await runResumeTriggers(db, "2026-12-17");
    expect((await getItem(db, milk.id))!.status).toBe("active");
  });

  it("cancels a planned one", async () => {
    const { mode } = await startMode(db, D, "away", { startsOn: "2026-12-20", endsOn: "2026-12-24" });
    await endMode(db, mode.id, D);
    expect(await nextMode(db, D)).toBeNull();
    expect(await activeMode(db, "2026-12-21")).toBeNull();
  });

  it("the person's own choices win over the rule", async () => {
    const gym = await createItem(db, { type: "todo", title: "Gym", pillar: "health" });
    const call = await createItem(db, { type: "reminder", title: "Call the plumber", remindAt: at("2026-12-11", "10:00").toISOString() });
    const p = await previewMode(db, "away", D, "2026-12-12", tz);
    expect(p.pauses.map((i) => i.id)).toEqual([gym.id]);
    expect(p.stays.map((i) => i.id)).toEqual([call.id]);
    const { pausedIds } = await startMode(db, D, "away", { endsOn: "2026-12-12", keep: [gym.id], hold: [call.id] });
    expect(pausedIds).toEqual([call.id]);
    await runResumeTriggers(db, "2026-12-13");
    const back = (await getItem(db, call.id))!;
    expect(new Date(back.remind_at!).toISOString()).toBe(at("2026-12-13", "10:00").toISOString());
  });

  it("spreads what fell due over the days after, and leaves what had already slipped", async () => {
    const old = await createItem(db, { type: "todo", title: "Old", pillar: "wisdom", dueDate: "2026-12-05" });
    const due = [];
    for (let i = 0; i < 5; i++) due.push(await createItem(db, { type: "todo", title: `Read ${i}`, pillar: "wisdom", dueDate: "2026-12-11" }));
    await startMode(db, D, "sick", { endsOn: "2026-12-12" });
    await runResumeTriggers(db, "2026-12-13");
    const days = await Promise.all(due.map(async (d) => (await getItem(db, d.id))!.due_date));
    expect(days.sort()).toEqual(["2026-12-13", "2026-12-13", "2026-12-13", "2026-12-14", "2026-12-14"]);
    expect((await getItem(db, old.id))!.due_date).toBe("2026-12-05");
  });

  it("undo puts the replaced mode back", async () => {
    const milk = await createItem(db, { type: "shopping", title: "Milk" });
    const trip = await startMode(db, D, "away", { endsOn: "2026-12-14" });
    const sick = await startMode(db, "2026-12-11", "sick");
    expect((await getItem(db, milk.id))!.status).toBe("active");
    await endMode(db, sick.mode.id, "2026-12-11");
    await restoreMode(db, sick.replaced!, "2026-12-11");
    const now = (await activeMode(db, "2026-12-11"))!;
    expect([now.id, now.ends_on]).toEqual([trip.mode.id, "2026-12-14"]);
    expect((await getItem(db, milk.id))!.status).toBe("paused");
  });

  it("Today counts what slipped but keeps it off the screen, and nothing vanishes after a long trip", async () => {
    const bill = await createItem(db, { type: "todo", title: "Pay rent", pillar: "wealth", dueDate: "2026-12-11" });
    await buildToday(db, D, tz);
    await startMode(db, D, "away", { endsOn: "2026-12-14" });
    const t = await buildToday(db, "2026-12-14", tz);
    expect([t.comingBack, t.overdue.length, t.due.length, t.waiting]).toEqual([false, 0, 0, 1]);
    const after = await buildToday(db, "2026-12-15", tz);
    expect(after.overdue.map((i) => i.id)).toEqual([bill.id]);
    expect((await getItem(db, bill.id))!.someday).toBe(false);
  });

  it("the brief is quiet: no slipped line, and no notification when there's nothing", async () => {
    await createItem(db, { type: "todo", title: "Old", pillar: "joy", dueDate: "2026-12-01" });
    expect((await buildBrief(db, "2026-12-11", tz)).lines.join()).toContain("slipped");
    await startMode(db, D, "sick", { endsOn: "2026-12-12" });
    const b = await buildBrief(db, "2026-12-11", tz);
    expect([b.title, b.lines, b.silent]).toEqual(["Rest today", ["Nothing to do but rest."], true]);
    expect((await planDay(db, "2026-12-11", tz, at(D, "20:00"))).pings).toEqual([]);
    expect((await planDay(db, "2026-12-13", tz, at(D, "20:00"))).pings.map((p) => p.kind)).toEqual(["brief"]);
  });

  it("tomorrow's brief already leaves out what a mode starting tomorrow will pause", async () => {
    const gym = await createItem(db, { type: "todo", title: "Gym", pillar: "health" });
    await setRepeat(db, gym.id, { every: "day", time: "07:00" }, tz, at(D, "20:00"));
    expect((await buildBrief(db, "2026-12-11", tz)).lines.join()).toContain("Gym");
    await startMode(db, D, "away", { startsOn: "2026-12-11", endsOn: "2026-12-13" });
    expect((await buildBrief(db, "2026-12-11", tz)).silent).toBe(true);
  });

  it("goal checks wait for the mode to end, then for a few ordinary days", async () => {
    await db.query(`insert into goals (pillar, title, status) values ('health', 'Fit', 'focus')`);
    expect(await reviewDue(db, D, 3)).toBe(true);
    await startMode(db, D, "sick", { endsOn: "2026-12-12" });
    expect(await reviewDue(db, "2026-12-11", 3)).toBe(false);
    await runResumeTriggers(db, "2026-12-13");
    expect(await reviewDue(db, "2026-12-13", 3)).toBe(false);
    expect(await reviewDue(db, "2026-12-15", 3)).toBe(true);
  });
});
