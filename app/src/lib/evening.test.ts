import assert from "node:assert/strict";
import { test } from "node:test";
import { clockLabel, closingDay, doneOn, digestLine, howItsGoing, isEvening, isHoliday, nudgeText, nudgeTimes, timeOnDay } from "./evening.ts";

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

test("the day runs until 4 in the morning", () => {
  assert.equal(closingDay(at(23, 22)), "2026-12-23");
  assert.equal(closingDay(at(24, 0, 40)), "2026-12-23");
  assert.equal(closingDay(at(24, 4)), "2026-12-24");
});

test("a photo added to a day's page lands on that day", () => {
  assert.deepEqual(timeOnDay("2026-12-23", at(23, 22), at(23, 9)), at(23, 22));
  assert.deepEqual(timeOnDay("2026-12-23", at(24, 1), at(23, 9)), at(24, 1));
  assert.deepEqual(timeOnDay("2026-12-23", at(26, 10), at(24, 0, 30)), at(24, 0, 30));
  assert.deepEqual(timeOnDay("2026-12-23", at(26, 10), at(25, 9)), at(23, 12));
});

test("the nudge rings every evening at the time set, but not for a day already closed", () => {
  const n = { on: true, time: "22:00" };
  const open = nudgeTimes(at(23, 20), n, null);
  assert.equal(open.length, 14);
  assert.deepEqual(open[0], { day: "2026-12-23", at: at(23, 22) });
  assert.equal(nudgeTimes(at(23, 20), n, "2026-12-23")[0]!.day, "2026-12-24");
  assert.equal(nudgeTimes(at(23, 22, 30), n, null)[0]!.day, "2026-12-24");
  assert.deepEqual(nudgeTimes(at(23, 20), { ...n, on: false }, null), []);
});

test("a nudge after midnight is about the night before", () => {
  const [first] = nudgeTimes(at(23, 20), { on: true, time: "00:30" }, null);
  assert.deepEqual(first, { day: "2026-12-23", at: at(24, 0, 30) });
  assert.equal(nudgeTimes(at(23, 23), { on: true, time: "00:30" }, "2026-12-23")[0]!.day, "2026-12-24");
});

test("evening starts two hours before the nudge, 8 pm at the latest", () => {
  assert.equal(isEvening(at(23, 19), { time: "22:00" }), false);
  assert.equal(isEvening(at(23, 20), { time: "22:00" }), true);
  assert.equal(isEvening(at(23, 19), { time: "21:00" }), true);
  assert.equal(isEvening(at(23, 20), { time: "00:30" }), true);
  assert.equal(isEvening(at(24, 1), { time: "22:00" }), true);
  assert.equal(isEvening(at(24, 9), { time: "22:00" }), false);
});

test("clock labels", () => {
  assert.equal(clockLabel("22:00"), "10 pm");
  assert.equal(clockLabel("22:30"), "10:30 pm");
  assert.equal(clockLabel("00:15"), "12:15 am");
});

test("how the journal is going", () => {
  const day = (d: number, mood: number | null) => ({ day: `2026-12-${String(d).padStart(2, "0")}`, mood, entries: 1 });
  assert.equal(howItsGoing([], at(23, 12)).count, 0);
  const lighter = howItsGoing([day(11, -1), day(12, -1), day(13, 0), day(18, 1), day(20, 1), day(22, 0), day(2, 2)], at(23, 12));
  assert.equal(lighter.count, 6);
  assert.match(lighter.line, /lighter/);
  assert.match(howItsGoing([day(20, -1), day(21, -2), day(22, -1)], at(23, 12)).line, /heavy/);
});

test("a day in one line", () => {
  const money = (n: number) => `₹${n}`;
  assert.equal(digestLine({ done: 4, focusMinutes: 50, steps: 8200, trained: true, spent: 640 }, money), "4 done · 50 min focus · trained · 8,200 steps · ₹640 spent");
  assert.equal(digestLine({ done: 0, focusMinutes: 0, steps: null, trained: false, spent: 0 }, money), "");
});

test("sick evenings stay quiet, and a vacation asks for one good thing", () => {
  const n = { on: true, time: "22:00" };
  const sick = [{ kind: "sick", from: "2026-12-23", to: "2026-12-24" }];
  assert.equal(nudgeTimes(at(23, 20), n, null, 14, sick)[0]!.day, "2026-12-25");
  const both = [{ kind: "away", from: "2026-12-22", to: "2026-12-30" }, ...sick];
  assert.equal(nudgeTimes(at(23, 20), n, null, 14, both)[0]!.day, "2026-12-25");
  assert.ok(isHoliday(nudgeText(at(25, 22), "away")));
  assert.ok(!isHoliday(nudgeText(at(25, 22))));
});

test("a tick for a day already over leaves today's reminder alone", () => {
  const now = new Date(2026, 11, 31, 4, 30);
  const nine = new Date(2026, 11, 31, 9).toISOString();
  assert.deepEqual(doneOn("2026-12-30", nine, now), { at: new Date(2026, 11, 30, 23, 59).toISOString(), ahead: true });
  assert.equal(doneOn("2026-12-30", new Date(2026, 11, 30, 22, 30).toISOString(), now).ahead, false);
  assert.deepEqual(doneOn("2026-12-31", nine, now), { at: now.toISOString(), ahead: false });
  assert.deepEqual(doneOn(undefined, nine, now), { at: now.toISOString(), ahead: false });
});
