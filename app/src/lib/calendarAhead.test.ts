import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarToSend } from "./calendarAhead.ts";

const now = new Date(2026, 11, 30, 9);
const ev = (title: string, d: number, h: number) => ({ title, start: new Date(2026, 11, d, h), end: new Date(2026, 11, d, h + 1) });

test("today goes to the day plan, the coming two weeks go to the chat", () => {
  const r = calendarToSend([ev("Dentist", 31, 11), ev("Standup", 30, 10)], now);
  assert.deepEqual(r.calendar.map((e) => e.title), ["Standup"]);
  assert.deepEqual(r.ahead?.events.map((e) => e.title), ["Standup", "Dentist"]);
  assert.equal(r.ahead?.through, "2027-01-13");
});

test("a calendar that couldn't be read says nothing; an empty one says it's empty", () => {
  assert.deepEqual(calendarToSend(null, now), { calendar: [], ahead: null });
  assert.deepEqual(calendarToSend([], now).ahead, { through: "2027-01-13", events: [] });
});

test("a very full calendar only claims the days it sent in full", () => {
  const many = Array.from({ length: 90 }, (_, n) => ev(`E${n}`, 30 + Math.floor(n / 20), 8));
  assert.equal(calendarToSend(many, now).ahead?.through, "2027-01-02");
  assert.equal(calendarToSend(Array.from({ length: 90 }, () => ev("x", 30, 8)), now).ahead, null);
});
