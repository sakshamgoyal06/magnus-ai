import assert from "node:assert/strict";
import { test } from "node:test";
import { addMilestone, along, blankDraft, canCatchUp, dayName, draftFrom, justReached, logAmount, logShape, logVerb, measureText, oneOf, readNumber, trackLine, withUnit, dueChoices, fitLine, goLine, lockBody, move, nextName, niceDay, pickDays, planWords, ready, spareLine, tellText } from "./path.ts";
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

const track = (over = {}) => ({ id: "t", kind: "count" as const, label: "Poems finished", unit: "poems", list: "poetry", from: null, health: null, ...over });

test("what a log is about follows what the goal counts", () => {
  assert.equal(logShape({ tracks: [track()] }).kind, "write");
  assert.equal(logShape({ tracks: [track({ list: "read", unit: "books" })] }).kind, "pick");
  assert.equal(logShape({ tracks: [track({ kind: "best", list: null })] }).kind, "number");
  assert.equal(logShape({}).kind, "words");
  assert.equal(logVerb({ tracks: [track()] }), "Write today's line");
});

test("one of them, and numbers as people type them", () => {
  assert.deepEqual(["poems", "stories", "movies", "books"].map(oneOf), ["poem", "story", "movie", "book"]);
  assert.deepEqual(["2.5", "2,500", "", "two", "-1"].map(readNumber), [2.5, 2500, null, null, null]);
});

test("a goal's numbers in words", () => {
  assert.deepEqual([withUnit(150000, "₹"), withUnit(5, "km"), withUnit(5, "")], ["₹1,50,000", "5 km", "5"]);
  assert.equal(measureText(ms({ measure: { track: "t", at: 5 } }), [track({ kind: "best", unit: "km" })]), "When you do 5 km in one go");
  assert.deepEqual(trackLine(track({ value: 1, target: 12 })), { big: "1", small: "of 12 poems" });
  assert.deepEqual(trackLine(track({ kind: "latest", unit: "kg", value: 78.4, target: 75 })), { big: "78.4 kg", small: "now, 75 kg to reach" });
  assert.equal(logAmount({ amount: 20, track_id: null }), "20 pages");
  assert.equal(logAmount({ amount: 2, track_id: "t" }, [track({ unit: "rounds" })]), "2 rounds");
  assert.equal(measureText(ms({ measure: { track: "t", at: 4 } }), [track()]), "When you have 4 poems");
  assert.equal(measureText(ms(), [track()]), null);
});

test("sees the milestone a log just reached, once", () => {
  const before = { milestones: [ms()] }, after = { milestones: [ms({ reached_on: today })] };
  assert.equal(justReached(before, after).length, 1);
  assert.equal(justReached(after, after).length, 0);
});

test("days: names, and a week to say it was done after all", () => {
  assert.deepEqual([dayName(today, today), dayName("2027-01-03", today), dayName("2027-01-01", today)], ["Today", "Yesterday", "Fri 1 Jan"]);
  assert.equal(canCatchUp({ day: "2027-01-01", state: "missed" }, today), true);
  assert.equal(canCatchUp({ day: "2026-12-20", state: "missed" }, today), false);
  assert.equal(canCatchUp({ day: "2027-01-01", state: "step" }, today), false);
});

test("a new milestone goes before the goal itself", () => {
  const all = addMilestone([ms({ id: "a" }), ms({ id: "goal" })], ms({ id: "new" }));
  assert.deepEqual(all.map((m) => m.id), ["a", "new", "goal"]);
});

test("an old goal's draft starts from what it already has", () => {
  const d = draftFrom({ goal: { id: "g", title: "Write 10 poems", pillar: "joy", why: null, measure: null, due_date: null }, action: "Write a line", days: ["mon", "wed"], time: "09:00", minutes: 10 }, "k", "2026-12-30");
  assert.equal(d.due, "2027-12-31");
  assert.deepEqual([d.goalId, d.days, d.minutes], ["g", ["mon", "wed"], 10]);
  assert.equal(ready(d, "week"), true);
});
