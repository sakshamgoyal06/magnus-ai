import assert from "node:assert/strict";
import { test } from "node:test";
import { countedLine, isNews, spanLabel, tripProblem, weekTitle, weekdayName, type Counted } from "./weekBook.ts";

const c = (title: string, line: string | null = null, undone = false): Counted => ({ id: title, kind: "routine", itemId: null, title, pillar: null, line, undone });

test("spans read like a person would say them", () => {
  assert.equal(spanLabel("2026-12-21", "2026-12-27"), "21 to 27 Dec");
  assert.equal(spanLabel("2026-12-28", "2027-01-03"), "28 Dec to 3 Jan");
  assert.equal(spanLabel("2026-12-28", "2026-12-28"), "28 Dec");
  assert.equal(weekdayName("2026-12-29"), "Tuesday");
});

test("a finished week is on top until Wednesday", () => {
  const w = { from: "2026-12-21", to: "2026-12-27", soFar: false };
  assert.equal(isNews(w, "2026-12-27"), true);
  assert.equal(isNews(w, "2026-12-30"), true);
  assert.equal(isNews(w, "2026-12-31"), false);
  assert.equal(isNews({ ...w, soFar: true }, "2026-12-24"), false);
  assert.equal(weekTitle(w, "2026-12-30"), "Your week");
  assert.equal(weekTitle(w, "2027-01-05"), "21 to 27 Dec");
  assert.equal(weekTitle({ ...w, soFar: true }, "2026-12-24"), "This week so far");
});

test("what was counted, without what was undone", () => {
  assert.equal(countedLine([c("Gym"), c("The Blue Umbrella", "20 pages"), c("Walk", null, true)]), "Gym and 20 pages of The Blue Umbrella");
  assert.equal(countedLine([c("Walk", null, true)]), "");
});

test("trip days have to make sense", () => {
  assert.equal(tripProblem({ title: "Goa", from: "2026-12-01", to: "2026-12-04" }), null);
  assert.ok(tripProblem({ title: " ", from: "2026-12-01", to: "2026-12-04" }));
  assert.ok(tripProblem({ title: "Goa", from: "2026-12-05", to: "2026-12-04" }));
  assert.ok(tripProblem({ title: "Goa", from: "2026-01-05", to: "2026-12-04" }));
});
