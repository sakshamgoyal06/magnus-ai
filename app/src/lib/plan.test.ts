import assert from "node:assert/strict";
import { test } from "node:test";
import { dayTitle, dropIndex, dropTime, invite, lengthText, rowLine, wantsPlan, type DayPlan, type PlanRow } from "./plan.ts";

const r = (title: string, from: string, to: string, x: Partial<PlanRow> = {}): PlanRow => ({
  key: `item:${title}`, kind: "item", id: title, itemId: title, title, from, to, minutes: 30, guessed: false, pillar: null, place: null, fixed: false, pinned: false, clash: false, ...x,
});
const quiet = { key: null, id: null, itemId: null };
const day = [r("Gym", "07:00", "08:00"), r("Breakfast", "08:00", "08:45", { ...quiet, kind: "meal" }), r("Work", "10:00", "19:00", { ...quiet, kind: "work" }), r("Pay", "10:00", "10:10"), r("Read", "20:00", "20:30")];

test("a dropped thing starts right after what it lands under", () => {
  assert.equal(dropTime(day, 1, 30, "06:30"), "08:10");
  assert.equal(dropTime(day, 2, 30, "06:30"), "08:45");
  assert.equal(dropTime(day, 5, 30, "06:30"), "20:40");
  // First of the day: just before the next thing, never before they're up.
  assert.equal(dropTime(day, 0, 20, "06:30"), "06:30");
  assert.equal(dropTime(day, 0, 20, "05:00"), "06:30");
  // Under the last thing at work, it goes after work; between work and its first short thing, it's in work.
  assert.equal(dropTime(day, 4, 30, "06:30"), "19:10");
  assert.equal(dropTime(day, 3, 15, "06:30"), "10:00");
  assert.equal(dropTime([], 0, 30, "09:12"), "09:12");
  assert.equal(dropTime(day, 1, 30, "15:03"), "15:03");
});

test("where the finger is decides the place", () => {
  const spots = [{ y: 0, h: 50 }, { y: 50, h: 50 }, { y: 100, h: 50 }];
  assert.deepEqual([0, 30, 80, 400].map((y) => dropIndex(spots, y)), [0, 1, 2, 3]);
});

test("the small line says what's odd, and one trip is one trip", () => {
  const rows = [r("Photos", "18:20", "18:50", { place: "Saket" }), r("Tailor", "18:50", "19:20", { place: "Saket" }), r("Journal", "21:25", "21:35", { clash: true })];
  assert.equal(rowLine(rows, 0, "21:30"), "Saket");
  assert.equal(rowLine(rows, 1, "21:30"), "Saket, same trip");
  assert.equal(rowLine(rows, 2, "21:30"), "Overlaps something else · Past your 21:30 stop");
  assert.equal(lengthText({ minutes: 90, guessed: true }), "~1h 30m");
});

test("the invite counts what's left, and a near-empty day isn't asked about", () => {
  const p = { locked: false, level: "over", headline: "25 min too much", cuts: [{}], count: { total: 9, done: 1, timed: 1 } } as unknown as DayPlan;
  assert.deepEqual(invite(p), { title: "8 things, 1 has a time", line: "Magnus has a draft ready. 25 min too much, and there's a way to make it fit." });
  assert.ok(wantsPlan(p));
  assert.ok(!wantsPlan({ ...p, locked: true }));
  assert.ok(!wantsPlan({ ...p, count: { total: 1, done: 0, timed: 0 } }));
  assert.equal(dayTitle("2027-01-04", "2027-01-03"), "Monday");
  assert.equal(dayTitle("2027-01-18", "2027-01-03"), "Monday 18 January");
});
