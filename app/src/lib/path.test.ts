import assert from "node:assert/strict";
import { test } from "node:test";
import { along, blankDraft, dueChoices, fitLine, goLine, lockBody, move, nextName, niceDay, pickDays, planWords, ready, spareLine, tellText } from "./path.ts";
import { WEEK } from "./rhythm.ts";

const today = "2027-01-04";
const ms = (over = {}) => ({ id: "a", title: "Two pages drawn", proof: null, due: "2027-01-29", sessions: 4, steps: [], reached_on: null, ...over });

test("a stage is ready only with what the next one needs", () => {
  const d = { ...blankDraft("k"), title: "Make a zine", due: "2027-03-31" };
  assert.equal(ready(d, "goal"), false);
  assert.equal(ready({ ...d, pillar: "joy" }, "goal"), true);
  assert.equal(ready(d, "week"), false);
  assert.equal(ready({ ...d, milestones: [ms()] }, "steps"), false);
  assert.equal(ready({ ...d, milestones: [ms({ steps: [{ id: "s", title: "Fold", minutes: 5, times: 1 }] })] }, "steps"), true);
});

test("the plan is made again when the goal, the answers or the week change, not for the witness", () => {
  const d = blankDraft("k");
  assert.notEqual(planWords(d), planWords({ ...d, minutes: 45 }));
  assert.notEqual(planWords(d), planWords({ ...d, answers: { q: "a" } }));
  assert.equal(planWords(d), planWords({ ...d, witness: "Meera", small: "x" }));
});

test("picks days with room, spread over the week", () => {
  const loads = WEEK.map((day) => ({ day, left: day === "sat" ? 600 : day === "mon" ? 20 : 200 }));
  const days = pickDays(loads, 3);
  assert.equal(days.length, 3);
  assert.ok(days.includes("sat") && !days.includes("mon") && !days.includes("fri") && !days.includes("sun"));
});

test("says how it's going in spare days", () => {
  const p = { milestones: [ms()], currentId: "a", lands: "2027-02-03" };
  assert.equal(spareLine({ ...p, spare: 3 }, today), "3 days to spare before 29 Jan");
  assert.equal(spareLine({ ...p, spare: 1 }, today), "1 day to spare before 29 Jan");
  assert.equal(spareLine({ ...p, spare: 0 }, today), "No days to spare before 29 Jan");
  assert.equal(spareLine({ ...p, spare: -2 }, today), "2 days short for 29 Jan. At this pace, 3 Feb");
});

test("says whether the plan fits", () => {
  assert.equal(fitLine({ fits: true, lands: "2027-03-01", available: 40, needed: 24, needDays: null }, "2027-03-31", today), "24 sittings, done around 1 Mar. That's 4 weeks before your date.");
  assert.match(fitLine({ fits: false, lands: "2027-05-01", available: 12, needed: 34, needDays: 6 }, "2027-01-31", today), /takes 34 sittings and there are 12 before 31 Jan/);
});

test("dates and choices", () => {
  assert.equal(niceDay("2028-02-01", today), "1 Feb 2028");
  assert.equal(nextName("2027-01-05", today), "Tomorrow");
  assert.equal(nextName("2027-01-07", today), "Thursday");
  assert.equal(dueChoices("2026-12-29").at(-1)?.due, "2027-12-31");
  assert.equal(dueChoices("2027-02-01").at(-1)?.due, "2027-12-31");
  assert.equal(goLine({ go: 2, times: 5 }), "go 2 of 5");
  assert.equal(goLine({ go: 1, times: 1 }), null);
});

test("what gets locked: blanks dropped, an if without a then dropped", () => {
  const b = lockBody({ ...blankDraft("k"), pillar: "joy", title: " Zine ", due: "2027-03-31", days: ["mon"], milestones: [ms(), ms({ title: " " })], obstacle: { if: "I'm late", then: "" } });
  assert.equal(b.goal.title, "Zine");
  assert.equal(b.milestones.length, 1);
  assert.equal(b.obstacle, null);
  assert.equal(b.part, null);
});

test("how far along, the message to a friend, and reordering", () => {
  assert.equal(along({ milestones: [ms({ reached_on: "2027-01-03", total: 4, left: 0 }), ms({ total: 4, left: 2 })] }), 0.75);
  assert.match(tellText({ goal: { title: "Make a zine", due_date: "2027-03-31" } as never, days: ["mon", "wed"], milestones: [ms()] }, today), /Make a zine, by 31 Mar\. I'm on it on Mon, Wed\. First stop: Two pages drawn, by 29 Jan/);
  assert.deepEqual(move([1, 2, 3], 0, 1), [2, 1, 3]);
  assert.deepEqual(move([1, 2, 3], 0, -1), [1, 2, 3]);
});
