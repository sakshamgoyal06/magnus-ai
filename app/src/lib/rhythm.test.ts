import assert from "node:assert/strict";
import { test } from "node:test";
import { GLYPHS } from "./icons/glyphs.ts";
import { blankDraft, describe, describeDays, draftBody, draftOf, STARTERS, toggleDay, typicalDay, WEEK, WORKDAYS, type Rhythm, type RoutineView } from "./rhythm.ts";

const r = (x: Partial<RoutineView>): RoutineView => ({
  id: "a", title: "Gym", kind: "routine", pillar: "health", part: "morning", at: null, time: "07:00", days: [...WEEK], minutes: 60, priority: "should",
  remind: true, link: null, goal_id: null, item_id: "i", needs_when: false, status: "active", doneToday: null, strip: [], planned: 0, done: 0, ...x,
});
const rhythm = (routines: RoutineView[], assumed = true): Rhythm => ({
  day: { wake: "06:30", shutdown: "21:30", workStart: "10:00", workEnd: "19:00" },
  assumedWork: assumed ? { time: "10:00", end: "19:00", days: [...WORKDAYS], minutes: 540 } : null,
  routines, check: { days: [], level: "easy", headline: "", line: "", suggestions: [] },
});

test("a typical day runs from waking up to its end with the gaps between", () => {
  const day = typicalDay(rhythm([r({}), r({ id: "b", title: "Read", time: "20:00", minutes: 30 })]), "mon");
  assert.deepEqual(day.map((s) => (s.kind === "free" ? `free ${s.minutes}` : s.title)), ["Wake up", "free 30", "Gym", "free 120", "Work", "free 60", "Read", "free 60", "Day ends"]);
  assert.ok(!typicalDay(rhythm([r({})]), "sat").some((s) => s.kind === "thing" && s.title === "Work"));
});

test("overlaps are marked, and a day ending past midnight still reads", () => {
  const day = typicalDay(rhythm([r({ time: "11:00" })]), "tue");
  assert.equal(day.filter((s) => s.kind === "thing" && s.clash).length, 2);
  const late = rhythm([r({ time: "22:30" })], false);
  late.day.shutdown = "00:30";
  assert.equal(typicalDay(late, "mon").at(-2)!.kind, "thing");
});

test("words for days and times", () => {
  assert.equal(describeDays(["fri", "mon"]), "Mon, Fri");
  assert.equal(describe(r({ kind: "block", time: "13:00", minutes: 480, days: [...WORKDAYS] })), "Weekdays, 13:00 to 21:00 · 8h");
  assert.deepEqual(toggleDay(["mon"], "mon"), ["mon"]);
});

test("an edit sends only what changed", () => {
  const was = r({});
  assert.deepEqual(draftBody({ ...draftOf(was), title: "Gym class" }, was), { title: "Gym class" });
  assert.deepEqual(draftBody({ ...draftOf(was), part: "evening" }, was), { part: "evening" });
  assert.deepEqual(draftBody({ ...draftOf(was), at: "06:45" }, was), { at: "06:45" });
  assert.deepEqual(draftBody({ ...draftOf(was), timesPerWeek: 3 }, was), { timesPerWeek: 3 });
  assert.deepEqual(draftBody(draftOf(r({ needs_when: true })), r({ needs_when: true })), { part: "morning" });
  assert.equal(draftBody(blankDraft({ title: " Swim " }), null).title, "Swim");
});

test("every starter has an icon", () => { for (const s of STARTERS) assert.ok(s.icon in GLYPHS, s.icon); });
