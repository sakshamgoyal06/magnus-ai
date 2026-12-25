import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeReviewInput } from "../ai/review.js";
import type { Brain, BrainInput, BrainOutput, SaveItem } from "../ai/brain.js";
import { OWNER_ID, scopedDb, type Db } from "../db/db.js";
import { createRootTestDb } from "../db/testDb.js";
import { runUserJobs } from "../jobs.js";
import { processCapture } from "./captures.js";
import { chatContext, describeContext } from "./chatContext.js";
import { saveSeason, upsertGoal } from "./goals.js";
import { createItem } from "./items.js";
import { nextReflection } from "./journal.js";
import { createRoutine } from "./routines.js";
import {
  findGaps, gatherReview, latestReview, markReviewSeen, reviewDue, runGoalReview, unseenReviews,
  type ReviewInput, type ReviewOutput, type Reviewer,
} from "./goalReview.js";

class FakeReviewer implements Reviewer {
  calls: ReviewInput[] = [];
  constructor(private out: (i: ReviewInput) => ReviewOutput | null) {}
  async review(i: ReviewInput) {
    this.calls.push(i);
    return { review: this.out(i), model: "claude-haiku-5-5", usage: { input: 1000, output: 200, cacheRead: 0 } };
  }
}

const answer = (i: ReviewInput): ReviewOutput => ({
  headline: "Wealth is getting worry but no action.",
  misaligned: [{ pillar: "wealth", goal_id: i.goals[0].id, what: "Three stressed moments about the job, no task.", evidence: "moments", suggestion: "Block 30 minutes tomorrow." }],
  next_steps: i.goals.filter((g) => !g.steps.length).map((g) => ({ goal_id: g.id, steps: ["Update your CV headline", "List 5 companies"], ask: null }))
    .concat([{ goal_id: "not-a-goal", steps: ["x"], ask: null }]),
  on_track: [],
});

let root: Db;
let db: Db;
const tz = "Asia/Kolkata";
beforeEach(async () => { root = await createRootTestDb(); db = scopedDb(root, OWNER_ID); });
afterEach(async () => { await root.close(); });

async function setup() {
  const job = await upsertGoal(db, { pillar: "wealth", title: "New job by March" });
  const run = await upsertGoal(db, { pillar: "health", title: "Run 5k" });
  await createItem(db, { type: "todo", title: "Buy running shoes", pillar: "health", goalId: run.id });
  await createItem(db, { type: "moment", title: "Stressed about the job hunt", pillar: "wealth" });
  await saveSeason(db, { non_negotiables: [{ title: "Gym 4x a week", when: "mornings", pillar: "health" }] });
  return { job, run };
}

describe("goal check", () => {
  it("flags goals with no next step and untracked non-negotiables", async () => {
    const { job } = await setup();
    const input = await gatherReview(db, { today: "2026-12-04", timeZone: tz, windowDays: 3 });
    const g = input.goals.find((x) => x.id === job.id)!;
    expect(g.steps).toEqual([]);
    expect(input.activity.wealth.moments).toEqual(["Stressed about the job hunt"]);
    expect(input.flags.join("\n")).toMatch(/"New job by March".*no next step/);
    expect(input.flags.join("\n")).toMatch(/"Gym 4x a week".*shows up nowhere/);
    expect(input.flags.join("\n")).not.toMatch(/"Run 5k"/);
    expect(describeReviewInput(input)).toContain("next steps linked: NONE");
  });

  it("counts a non-negotiable as tracked when its words show up", async () => {
    await setup();
    await createItem(db, { type: "todo", title: "gym session", pillar: "health" });
    const input = await gatherReview(db, { today: "2026-12-04", timeZone: tz, windowDays: 3 });
    expect(input.nonNegotiables[0].seen).toBeGreaterThan(0);
    expect(findGaps(input).join("\n")).not.toMatch(/Gym/);
  });

  it("sees habit ticks, book progress and training, and doesn't call that nothing", async () => {
    const read = await upsertGoal(db, { pillar: "wisdom", title: "Read 12 books" });
    const fit = await upsertGoal(db, { pillar: "health", title: "Get fit" });
    const ctx = { tz, now: new Date("2026-12-01T04:00:00Z") };
    const habit = await createRoutine(db, { title: "Read a page", pillar: "wisdom", goalId: read.id, at: "21:00" }, ctx);
    await db.query(`insert into routine_log (routine_id, day, state) values ($1, '2026-12-02', 'done'), ($1, '2026-12-03', 'skipped'), ($1, '2026-11-20', 'done')`, [habit.id]);
    await db.query(`insert into items (type, list, title, pillar, status, progress) values ('list_item', 'read', 'A Long Book', 'wisdom', 'doing', '{"current": 10}'::jsonb)`);
    await db.query(`insert into health_summaries (summary, fetched_at) values ($1::jsonb, now())`, [JSON.stringify({
      version: 1, today: "2026-12-04", targets: { steps: 8000 },
      days: [{ date: "2026-12-02", workouts: [{ title: "Pull", durationMin: 39 }] }, { date: "2026-12-03", readings: { steps: 9000 } }, { date: "2026-11-30", workouts: [{ title: "Old" }] }],
    })]);
    await db.query(`update items set created_at = '2026-11-01', completed_at = null`);

    const input = await gatherReview(db, { today: "2026-12-04", timeZone: tz, windowDays: 3 });
    expect(input.habits).toMatchObject([{ goal_id: read.id, repeats: "every day", done: ["2026-12-02"], skipped: ["2026-12-03"] }]);
    expect(input.lists).toMatchObject([{ title: "A Long Book", progress: "at 10" }]);
    expect(input.healthActiveDays).toBe(2);
    expect(input.flags.join("\n")).not.toMatch(/Nothing was planned/);
    expect(findGaps({ ...input, habits: [], healthActiveDays: 0 }).filter((f) => f.startsWith("Nothing was planned")).length).toBe(2);

    const text = describeReviewInput(input);
    expect(text).toContain('for goal "Read 12 books"');
    expect(text).toContain("done 2026-12-02; let go 2026-12-03");
    expect(text).toContain("read: A Long Book, doing, at 10");
    expect(text).toContain('trained "Pull" 39 min');
    expect(input.goals.map((g) => g.id)).toContain(fit.id);
  });

  it("covers the full days since the last check, and keeps the end of a long message", async () => {
    await setup();
    const long = `${"a good day at work. ".repeat(20)}and I read 10 pages`;
    await db.query(`insert into captures (client_id, kind, text, status, captured_at) values ('c1', 'text', $1, 'processed', '2026-12-01T10:00:00+05:30'), ('c2', 'text', 'too old', 'processed', '2026-11-30T23:00:00+05:30')`, [long]);
    const input = await gatherReview(db, { today: "2026-12-04", timeZone: tz, windowDays: 3 });
    expect(input.said).toHaveLength(1);
    expect(input.said[0]).toMatch(/read 10 pages$/);
  });

  it("stores the review, drops made-up goal ids, and shows it on Today", async () => {
    const { job } = await setup();
    const r = await runGoalReview(db, new FakeReviewer(answer), { today: "2026-12-04", timeZone: tz, windowDays: 3 });
    expect(r!.review.next_steps.map((n) => n.goal_id)).toEqual([job.id]);
    expect(r!.text).toContain("New job by March. Try: 1) Update your CV headline 2) List 5 companies");
    expect((await nextReflection(db, new Date(Date.now() + 1_000)) /* show_from is the real now() */)?.kind).toBe("goal_check");
    expect((await unseenReviews(db)).map((x) => x.id)).toEqual([r!.id]);
    await markReviewSeen(db, r!.id);
    expect(await unseenReviews(db)).toEqual([]);
  });

  it("runs every N days, in the day, once", async () => {
    await setup();
    const reviewer = new FakeReviewer(answer);
    const deps = { journaler: { async structure() { return { structured: null, invalid: true }; } }, google: null, mail: null, reviewer, reviewEveryDays: 3 };
    const u = { id: OWNER_ID, time_zone: tz };
    await runUserJobs(root, u, deps, new Date("2026-12-04T01:00:00Z")); // 06:30 IST: too early
    expect(reviewer.calls.length).toBe(0);
    await runUserJobs(root, u, deps, new Date("2026-12-04T04:00:00Z")); // 09:30 IST
    await runUserJobs(root, u, deps, new Date("2026-12-04T04:10:00Z"));
    expect(reviewer.calls.length).toBe(1);
    await runUserJobs(root, u, deps, new Date("2026-12-06T05:00:00Z")); // 2 days later: not due
    expect(reviewer.calls.length).toBe(1);
    expect(await reviewDue(db, "2026-12-07", 3)).toBe(true);
    await runUserJobs(root, u, deps, new Date("2026-12-07T05:00:00Z"));
    expect(reviewer.calls.length).toBe(2);
    expect(reviewer.calls[1].lastReview?.run_on).toBe("2026-12-04");
    expect((await latestReview(db))?.run_on).toBe("2026-12-07");
  });

  it("doesn't run with no goals or when turned off", async () => {
    const reviewer = new FakeReviewer(answer);
    const base = { journaler: { async structure() { return { structured: null, invalid: true }; } }, google: null, mail: null, reviewer };
    await runUserJobs(root, { id: OWNER_ID, time_zone: tz }, { ...base, reviewEveryDays: 3 }, new Date("2026-12-04T05:00:00Z"));
    await setup();
    await runUserJobs(root, { id: OWNER_ID, time_zone: tz }, { ...base, reviewEveryDays: 0 }, new Date("2026-12-05T05:00:00Z"));
    expect(reviewer.calls.length).toBe(0);
  });
});

describe("next steps in chat", () => {
  const blank: SaveItem = {
    type: "todo", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null,
    event_start: null, event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null,
    url: null, goal_id: null, fit: null, progress: null,
  };

  it("shows goals with no next step and the last goal check to Magnus", async () => {
    const { job } = await setup();
    await runGoalReview(db, new FakeReviewer(answer), { today: "2026-12-04", timeZone: tz, windowDays: 3 });
    const text = describeContext(await chatContext(db, { today: "2026-12-04", timeZone: tz }));
    expect(text).toContain(`New job by March [${job.id}]`);
    expect(text).toContain("next steps: NONE YET");
    expect(text).toContain("next steps: Buy running shoes");
    expect(text).toContain("Your last goal check (2026-12-04)");
  });

  it("links todos Magnus files to the goal, ignoring made-up ids", async () => {
    const { job } = await setup();
    const brain: Brain = {
      async process(_: BrainInput): Promise<BrainOutput> {
        return {
          reply: "Added.", invalid: 0,
          actions: [
            { tool: "save_item", input: { ...blank, title: "Update CV headline", pillar: "wealth", goal_id: job.id } },
            { tool: "save_item", input: { ...blank, title: "List 5 companies", pillar: "wealth", goal_id: "made-up" } },
          ],
        };
      },
    };
    const r = await processCapture({ db, brain, transcriber: null, timeZone: tz, now: () => new Date("2026-12-04T06:00:00Z") },
      { clientId: "goal-steps-1", kind: "text", text: "yes add those" });
    const items = r.cards.map((c) => (c.kind === "saved" ? c.item : null));
    expect(items[0]?.goal_id).toBe(job.id);
    expect(items[1]?.goal_id).toBeNull();
  });
});
