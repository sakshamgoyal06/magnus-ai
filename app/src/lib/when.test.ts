import assert from "node:assert/strict";
import { test } from "node:test";
import { whenLabel } from "./logic.ts";
import { pickFrom, quickWhens, repeatFallsOn, repeatFrom, whenPatch, withWhen } from "./when.ts";

const now = new Date(2026, 11, 30, 7, 23);
const none = { due_date: null, remind_at: null, event_start: null, event_end: null };
const at = new Date(2027, 0, 3, 19, 0);

test("a picked date shows, whatever the thing had before", () => {
  const old = new Date(2026, 11, 31, 9, 0).toISOString();
  for (const item of [none, { ...none, due_date: "2026-12-31" }, { ...none, remind_at: old }, { ...none, due_date: "2026-12-29", remind_at: old },
    { ...none, event_start: old, event_end: new Date(2026, 11, 31, 10, 30).toISOString() }]) {
    const after = withWhen(item, whenPatch(item, at));
    assert.match(whenLabel(after, now)!, /3 Jan 19:00$/);
    if (!item.event_start) assert.equal(after.due_date, "2027-01-03"); // never left behind on the old day
  }
});

test("an event keeps its length and its reminder's lead", () => {
  const e = { ...none, event_start: new Date(2026, 11, 31, 9, 0).toISOString(), event_end: new Date(2026, 11, 31, 10, 30).toISOString(), remind_at: new Date(2026, 11, 31, 8, 30).toISOString() };
  const after = withWhen(e, whenPatch(e, at));
  assert.equal(after.event_end, new Date(2027, 0, 3, 20, 30).toISOString());
  assert.equal(after.remind_at, new Date(2027, 0, 3, 18, 30).toISOString());
});

test("no date clears the day and the reminder", () => {
  const item = { ...none, due_date: "2026-12-31", remind_at: at.toISOString() };
  assert.equal(whenLabel(withWhen(item, whenPatch(item, null)), now), null);
});

test("a repeating thing without a due day doesn't get one", () => {
  assert.deepEqual(whenPatch(none, at, true), { remindAt: at.toISOString() });
});

test("quick answers say what they will do", () => {
  assert.deepEqual(quickWhens(now).map((q) => [q.label, q.at.getDate(), q.at.getHours()]), [["Tonight", 30, 20], ["Tomorrow", 31, 9]]);
  const late = quickWhens(new Date(2026, 11, 30, 21, 10))[0]!;
  assert.deepEqual([late.label, late.at.getHours()], ["In 1 hour", 22]);
});

test("the dialogs open on the date it has, never on one that passed", () => {
  assert.equal(pickFrom({ ...none, due_date: "2027-01-03" }, now).getTime(), new Date(2027, 0, 3, 9, 0).getTime());
  assert.equal(pickFrom({ ...none, remind_at: at.toISOString() }, now).getTime(), at.getTime());
  assert.equal(pickFrom({ ...none, due_date: "2026-12-01" }, now).getTime(), new Date(2026, 11, 31, 9, 0).getTime());
});

test("repeats", () => {
  assert.equal(repeatFallsOn({ every: "week", on: ["sun"] }, at), true);
  assert.equal(repeatFallsOn({ every: "week", on: ["mon"] }, at), false);
  assert.equal(repeatFallsOn({ every: "weekday" }, at), false);
  assert.equal(repeatFallsOn({ every: "month", day_of_month: 31 }, new Date(2027, 1, 28)), true);
  assert.deepEqual(repeatFrom({ ...none, remind_at: at.toISOString() }, "week", now), { every: "week", time: "19:00", on: ["sun"] });
  assert.deepEqual(repeatFrom({ ...none, due_date: "2027-01-03" }, "month", now), { every: "month", time: "09:00", day_of_month: 3 });
});
