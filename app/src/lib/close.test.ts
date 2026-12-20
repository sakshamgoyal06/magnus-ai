import { test } from "node:test";
import assert from "node:assert/strict";
import { backLabel, weekLine, whenDay } from "./close.ts";

test("give it a when: tomorrow, the coming weekend, next Monday, someday", () => {
  // 2026-12-20 is a Sunday, 2026-12-23 a Wednesday, 2026-12-26 a Saturday.
  assert.equal(whenDay("tomorrow", "2026-12-20"), "2026-12-21");
  assert.equal(whenDay("weekend", "2026-12-20"), "2026-12-26");
  assert.equal(whenDay("weekend", "2026-12-23"), "2026-12-26");
  assert.equal(whenDay("weekend", "2026-12-26"), "2027-01-02");
  assert.equal(whenDay("next_week", "2026-12-20"), "2026-12-21");
  assert.equal(whenDay("next_week", "2026-12-23"), "2026-12-28");
  assert.equal(whenDay("next_week", "2026-12-28"), "2027-01-04");
  assert.equal(whenDay("someday", "2026-12-20"), null);
});

test("when it comes back, in words", () => {
  assert.equal(backLabel("2026-12-20", "2026-12-20"), "Today");
  assert.equal(backLabel("2026-12-21", "2026-12-20"), "Tomorrow");
  assert.equal(backLabel(null, "2026-12-20"), null);
  assert.equal(backLabel(null, "2026-12-20", "Rahul"), "When you see Rahul");
});

test("the week in one line", () => {
  assert.equal(weekLine({ captures: 0, daysCaptured: 0, done: 0 }), "A quiet week. Nothing came in.");
  assert.equal(weekLine({ captures: 12, daysCaptured: 4, done: 3 }), "12 things captured on 4 of 7 days, 3 done.");
  assert.equal(weekLine({ captures: 1, daysCaptured: 1, done: 0 }), "1 thing captured on 1 of 7 days.");
});
