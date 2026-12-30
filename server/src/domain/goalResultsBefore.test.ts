import { expect, it } from "vitest";
import { createTestDb } from "../db/testDb.js";
import { countables } from "./counting.js";
import { logGoal, logsFromHealth } from "./goalResults.js";
import { lockPath, pathViews, setMilestones, tickPath } from "./path.js";

/** On its own, because "is the table there" is remembered once it's true. */
it("before goal_results.sql is run, paths lock, tick and change as they did, and nothing new is asked of the database", async () => {
  const db = await createTestDb();
  await db.root.query(`drop table goal_log`);
  await db.root.query(`alter table goal_paths drop column tracks, drop column by_workout`);
  const ctx = { tz: "Asia/Kolkata", now: new Date("2027-01-04T08:00:00+05:30") };
  const p = await lockPath(db, {
    lockKey: "lock-key-1", goal: { pillar: "joy", title: "Write 3 poems", due: "2027-06-30" }, days: ["mon", "tue"], minutes: 10, at: "19:00",
    tracks: [{ id: "poems", kind: "count", label: "Poems", unit: "poems", list: "poetry" }],
    milestones: [{ title: "First", sessions: 1, steps: [{ title: "Write", minutes: 10, times: 1 }], measure: { track: "poems", at: 1 } }, { title: "All", sessions: 3 }],
  }, ctx);
  expect(p).toMatchObject({ canLog: false, tracks: [], results: [], state: "step" });
  expect(p.milestones[0]!.measure).toBeNull();
  const v = await tickPath(db, p.goal.id, "step", ctx);
  expect(v).toMatchObject({ state: "check", totals: { steps: 1 } });
  expect((await setMilestones(db, p.goal.id, { milestones: v.milestones }, ctx)).milestones).toHaveLength(2);
  await expect(logGoal(db, p.goal.id, { key: "key-key-key", note: "x" }, ctx)).rejects.toThrow("goal_results.sql");
  await logsFromHealth(db, { version: 1, today: "2027-01-04" }, ctx);
  expect((await countables(db, "2027-01-04", ctx, { progress: true })).some((c) => c.kind === "measure")).toBe(false);
  expect(await pathViews(db, ctx)).toHaveLength(1);
  await db.close();
});
