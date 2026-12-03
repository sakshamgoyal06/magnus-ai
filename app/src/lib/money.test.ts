import { test } from "node:test";
import assert from "node:assert/strict";
import { monthLabel, rupees, shiftMonth } from "./money.ts";

test("rupees use Indian grouping", () => {
  assert.equal(rupees(0), "₹0");
  assert.equal(rupees(450), "₹450");
  assert.equal(rupees(1299.5), "₹1,299.50");
  assert.equal(rupees(123456), "₹1,23,456");
  assert.equal(rupees(12345678), "₹1,23,45,678");
  assert.equal(rupees(-80), "−₹80");
});

test("months step across years", () => {
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(monthLabel("2026-12"), "December 2026");
  assert.equal(monthLabel("2026-12", true), "Dec");
});
