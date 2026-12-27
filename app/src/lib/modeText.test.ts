import assert from "node:assert/strict";
import { test } from "node:test";
import { modeLine, modeTitle } from "./modeText.ts";

test("a mode says when it is, planned or on", () => {
  const m = { label: "Vacation", kind: "away" as const, starts_on: "2027-01-01", ends_on: "2027-01-04" };
  assert.equal(modeTitle(m, "2026-12-27"), "Vacation, Fri 1 Jan to Mon 4 Jan");
  assert.equal(modeTitle({ ...m, ends_on: "2027-01-01" }, "2026-12-27"), "Vacation on Fri 1 Jan");
  assert.equal(modeTitle(m, "2027-01-02"), "Vacation until Mon 4 Jan");
  assert.equal(modeTitle(m, "2027-01-04"), "Vacation, last day");
});

test("what waits is counted, not listed", () => {
  assert.equal(modeLine("sick", 0), "Routines and work are paused. Rest is the plan.");
  assert.match(modeLine("away", 1), /1 older thing waits until it ends\.$/);
});
