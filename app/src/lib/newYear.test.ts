import { test } from "node:test";
import assert from "node:assert/strict";
import { applyBreakdown, blankGoal, builtInBreakdown, finishBody, goalReady, habitWhen, journeyYear, seedGoals, toggleDay, type Draft } from "./newYear.ts";

test("offered from 15 Dec to 31 Jan for the year being planned", () => {
  assert.equal(journeyYear("2026-12-14"), null);
  assert.equal(journeyYear("2026-12-20"), 2027);
  assert.equal(journeyYear("2027-01-31"), 2027);
  assert.equal(journeyYear("2027-02-01"), null);
});

test("built-in breakdown fits the goal's shape", () => {
  const run = builtInBreakdown("health", "Run a 10k");
  assert.equal(run.habit.action, "Run 30 min");
  assert.deepEqual(run.habit.on, ["mon", "wed", "fri"]);
  assert.equal(run.milestones.length, 4);
  assert.equal(builtInBreakdown("wisdom", "Read 24 books").minimum, "Read one page");
  assert.equal(builtInBreakdown("wealth", "Save 5 lakh").habit.action, "Move savings on payday");
  assert.equal(builtInBreakdown("joy", "Ladakh road trip").habit.every, "week");
});

test("habit days read well and the last day stays", () => {
  assert.equal(habitWhen({ every: "week", on: ["fri", "mon", "wed"] }), "Every Mon, Wed, Fri");
  assert.equal(habitWhen({ every: "weekday", on: null }), "Every weekday");
  assert.deepEqual(toggleDay(["mon"], "mon"), ["mon"]);
  assert.deepEqual(toggleDay(["fri"], "mon"), ["mon", "fri"]);
});

test("a breakdown never overwrites what they typed", () => {
  const g = { ...blankGoal("a", "health", "Run a 10k"), minimum: "Walk 10 min" };
  const out = applyBreakdown(g, builtInBreakdown("health", "Run a 10k"));
  assert.equal(out.minimum, "Walk 10 min");
  assert.equal(out.habit.action, "Run 30 min");
  assert.ok(out.planned && goalReady(out));
});

test("kept and levelled-up goals seed next year; done and let go don't", () => {
  let n = 0;
  const open = [
    { id: "g1", pillar: "health" as const, title: "Run a 5k", why: null, measure: "5k", status: "focus" },
    { id: "g2", pillar: "wealth" as const, title: "Ship v1", why: "freedom", measure: null, status: "waiting" },
    { id: "g3", pillar: "wisdom" as const, title: "French", why: null, measure: null, status: "focus" },
  ];
  const choices: Draft["choices"] = { g1: { choice: "level_up", newTitle: "Run a 10k" }, g2: { choice: "keep" }, g3: { choice: "let_go" } };
  const seeded = seedGoals(open, choices, [], () => `k${n++}`);
  assert.deepEqual(seeded.map((g) => [g.title, g.fromChoice]), [["Run a 10k", "level_up"], ["Ship v1", "keep"]]);
  assert.equal(seeded[0]!.measure, "");
  assert.equal(seeded[1]!.why, "freedom");
  // Seeding again keeps their edits and doesn't double up.
  const again = seedGoals(open, choices, [{ ...seeded[1]!, title: "Ship v1 to 100 users" }], () => `k${n++}`);
  assert.equal(again.length, 2);
  assert.ok(again.some((g) => g.title === "Ship v1 to 100 users"));

  const draft: Draft = {
    year: 2027, step: "finale", rating: 7, wins: ["Shipped"], lessons: [], leave: [], choices, word: "Build", northStar: "",
    goals: again.map((g) => applyBreakdown(g, builtInBreakdown(g.pillar, g.title))), letter: " ", finishKey: "fk-12345678",
  };
  const body = finishBody(draft, open);
  assert.deepEqual(body.closeGoals, [{ id: "g3", status: "dropped" }]);
  const level = body.goals.find((g) => g.title === "Run a 10k")!;
  assert.equal(level.builtOn, "g1");
  assert.equal(level.id, null);
  assert.equal(body.goals.find((g) => g.title.startsWith("Ship"))!.id, "g2");
  assert.equal(body.letter, null);
});
