import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PathCoach } from "../ai/path.js";
import { createApp } from "../app.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { doneRecurring, nightlySweep, rollOver } from "../domain/comebacks.js";
import { chatContext, describeContext } from "../domain/chatContext.js";
import { gatherReview } from "../domain/goalReview.js";

const TOKEN = "test-token-that-is-long-enough-123";
const TZ = "Asia/Kolkata";
let db: ScopedDb;
let server: Server;
let base: string;
let now: Date;
let coach: Partial<PathCoach>;

async function call(path: string, json?: unknown, method = json === undefined ? "GET" : "POST") {
  const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
  const res = await fetch(base + path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: res.status, body: await res.json() as any };
}
/** Morning of a day in IST. 2027-01-04 is a Monday. */
const at = (day: string, hm = "08:00") => { now = new Date(`${day}T${hm}:00+05:30`); };
/** Close the day the way the server does: the night sweep, then the morning's roll over. */
async function night(day: string, next: string) {
  at(day, "23:55"); await nightlySweep(db, day, TZ, now);
  at(next); await rollOver(db, next, TZ);
}

const none = { out: null, model: null, usage: null };
beforeEach(async () => {
  db = await createTestDb();
  coach = {};
  at("2027-01-04");
  const app = createApp({
    db: db.root, brain: { async process() { return { invalid: 0, reply: null, actions: [] }; } } as never,
    journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN, timeZone: TZ, now: () => now,
    pathCoach: {
      questions: async (i) => coach.questions?.(i) ?? none, plan: async (i) => coach.plan?.(i) ?? none,
      next: async (i) => coach.next?.(i) ?? none, split: async (i) => coach.split?.(i) ?? none,
    },
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

const PLAN = [
  { title: "Two zine pages drawn", proof: "They're on my wall", sessions: 4, steps: [{ title: "Fold one sheet into a blank zine", minutes: 10, times: 1 }, { title: "Draw a page", minutes: 25, times: 2 }, { title: "Ink both pages", minutes: 25, times: 1 }] },
  { title: "Ten copies printed", proof: null, sessions: 5 },
];
const lock = (over: Record<string, unknown> = {}) => call("/v1/paths", {
  lockKey: "lock-key-1", goal: { pillar: "joy", title: "Make a zine", why: "I miss drawing", measure: "Ten copies given away", due: "2027-03-31" },
  milestones: PLAN, days: ["mon", "wed", "fri"], minutes: 25, at: "19:00", small: "Doodle for two minutes", obstacle: { if: "I get home late", then: "do the small one before dinner" }, witness: "Meera", ...over,
});
const view = async (id: string) => (await call(`/v1/paths/${id}`)).body;
const itemTitle = async (id: string) => (await db.query<{ title: string }>(`select title from items where id = $1`, [id]))[0]!.title;

describe("breaking a goal down", () => {
  it("works with no model at all, from what the New Year journey already holds", async () => {
    const q = await call("/v1/paths/questions", { goal: { pillar: "wisdom", title: "Read 12 books", due: "2027-12-31" } });
    expect(q.body.by).toBe("built_in");
    const d = await call("/v1/paths/draft", { goal: { pillar: "wisdom", title: "Read 12 books", due: "2027-12-31" }, days: ["mon", "tue", "wed", "thu", "fri"], minutes: 30, answers: [] });
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ by: "built_in", fit: { fits: true } });
    expect(d.body.milestones[0].steps.length).toBeGreaterThan(1);
    expect(d.body.week.days).toHaveLength(7);
  });
  it("uses Magnus's plan, puts the dates on itself, and says when it won't fit", async () => {
    let seen: any;
    coach.plan = async (i) => { seen = i; return { out: { milestones: PLAN.map((m) => ({ ...m, proof: m.proof ?? "", steps: m.steps ?? [], sessions: m.steps ? 4 : 30 })), small: "Doodle", obstacles: [] }, model: "claude-sonnet-5", usage: { input: 1, output: 1 } }; };
    const d = await call("/v1/paths/draft", { goal: { pillar: "joy", title: "Make a zine", due: "2027-01-31" }, days: ["mon", "wed", "fri"], minutes: 25, answers: [{ q: "Drawn before?", a: "Long ago" }], feedback: "Less folding" });
    expect(seen).toMatchObject({ daysPerWeek: 3, sessions: 12, feedback: "Less folding", answers: [{ a: "Long ago" }] });
    expect(d.body).toMatchObject({ by: "magnus", fit: { fits: false, available: 12, needed: 34, needDays: null } });
    const f = await call("/v1/paths/fit", { milestones: d.body.milestones, due: "2027-06-30", days: ["mon", "wed", "fri"], minutes: 25 });
    expect(f.body.fit.fits).toBe(true);
    expect(f.body.milestones[0].id).toBe(d.body.milestones[0].id);
  });
  it("falls back when the model throws", async () => {
    coach.plan = async () => { throw new Error("down"); };
    const d = await call("/v1/paths/draft", { goal: { pillar: "joy", title: "Make a zine", due: "2027-06-30" }, days: ["mon"], minutes: 25 });
    expect(d.body.by).toBe("built_in");
  });
});

describe("a locked goal", () => {
  it("becomes one repeating step at a real time, and leads its pillar", async () => {
    const { status, body } = await lock();
    expect(status).toBe(201);
    expect(body).toMatchObject({ state: "step", time: "19:00", days: ["mon", "wed", "fri"], witness: "Meera", step: { title: "Fold one sheet into a blank zine", go: 1, times: 1, nth: 1, of: 3 }, goal: { status: "focus" }, today: { isGoalDay: true, did: [] } });
    // Locked twice (a retry): still one goal, one item.
    const again = await lock();
    expect(again.body.goal.id).toBe(body.goal.id);
    expect(await db.query(`select 1 from items where url like 'lifeos://path/%'`)).toHaveLength(1);
    expect(await itemTitle(body.itemId)).toBe("Fold one sheet into a blank zine");
    const today = (await call("/v1/today")).body;
    expect(today.paths).toHaveLength(1);
  });

  it("moves to the next step when the item is ticked anywhere, and back when that's undone", async () => {
    const { body: p } = await lock();
    await doneRecurring(db, p.itemId, now);
    let v = await view(p.goal.id);
    expect(v.today.did).toEqual([{ title: "Fold one sheet into a blank zine", kind: "step" }]);
    expect(v.step).toMatchObject({ title: "Draw a page", go: 1, times: 2 });
    expect(await itemTitle(p.itemId)).toBe("Draw a page");
    v = (await call(`/v1/paths/${p.goal.id}/tick`, { kind: null })).body;
    expect(v.today.did).toEqual([]);
    expect(await itemTitle(p.itemId)).toBe("Fold one sheet into a blank zine");
    expect((await db.query(`select 1 from path_log`))).toHaveLength(0);
  });

  it("counts the small one for the day, not for the step; a second go the same day is a bonus", async () => {
    const { body: p } = await lock();
    let v = (await call(`/v1/paths/${p.goal.id}/tick`, { kind: "small" })).body;
    expect(v.today.did).toEqual([{ title: "Doodle for two minutes", kind: "small" }]);
    expect(v.step.title).toBe("Fold one sheet into a blank zine");
    v = (await call(`/v1/paths/${p.goal.id}/tick`, { kind: "step" })).body;
    expect(v.today.did).toHaveLength(2);
    expect(v.step.title).toBe("Draw a page");
    v = (await call(`/v1/paths/${p.goal.id}/tick`, { kind: null })).body;
    expect(v.today.did).toHaveLength(1);
    expect(v.step.title).toBe("Fold one sheet into a blank zine");
  });

  it("counts a tap once however often it arrives, and on the day it was made", async () => {
    const { body: p } = await lock();
    const tap = { kind: "step", day: "2027-01-04", had: 0 };
    await call(`/v1/paths/${p.goal.id}/tick`, tap);
    let v = (await call(`/v1/paths/${p.goal.id}/tick`, tap)).body;
    expect(v.totals.steps).toBe(1);
    // Tapped offline on Wednesday, sent on Thursday.
    await night("2027-01-04", "2027-01-05"); await night("2027-01-05", "2027-01-06"); await night("2027-01-06", "2027-01-07");
    expect((await view(p.goal.id)).today.missed).toBe(1);
    v = (await call(`/v1/paths/${p.goal.id}/tick`, { kind: "step", day: "2027-01-06", had: 0 })).body;
    expect(v.today).toMatchObject({ missed: 0, did: [] });
    expect(v.totals.steps).toBe(2);
  });

  it("never piles up: after two missed days the small one leads, after three it offers to change the plan", async () => {
    const { body: p } = await lock();
    const spare = p.spare;
    await call(`/v1/paths/${p.goal.id}/tick`, { kind: "step" });
    const days = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11", "2027-01-12", "2027-01-13"];
    for (let i = 0; i < 5; i++) await night(days[i]!, days[i + 1]!); // Sat 9 Jan; Wed and Fri missed
    let v = await view(p.goal.id);
    expect(v.today).toMatchObject({ missed: 2, leadSmall: true, isGoalDay: false, nextDay: "2027-01-11" });
    expect(v.spare).toBe(spare - 2);
    expect(v.ask).toBeNull();
    expect(await itemTitle(p.itemId)).toBe("Doodle for two minutes");
    const [n] = await db.query<{ n: number }>(`select count(*)::int as n from items where goal_id = $1 and type <> 'moment'`, [p.goal.id]);
    expect(n!.n).toBe(1);
    for (let i = 5; i < 8; i++) await night(days[i]!, days[i + 1]!); // Tue 12 Jan; Monday missed too
    v = await view(p.goal.id);
    expect(v.today.missed).toBe(3);
    expect(v.ask).toBe("missed");
    expect(v.options.map((o: any) => o.kind)).toEqual(["smaller", "fewer_days", "later", "more_days"]);
    // Keeping it is an answer too, for a week.
    v = (await call(`/v1/paths/${p.goal.id}/keep`, {})).body;
    expect(v.ask).toBeNull();
    // Ticking the renamed item counts as the small one, and the whole step is back next time.
    at("2027-01-13");
    await doneRecurring(db, p.itemId, now);
    v = await view(p.goal.id);
    expect(v.today.did[0]).toMatchObject({ kind: "small" });
    expect(await itemTitle(p.itemId)).toBe("Draw a page");
  });

  it("a vacation doesn't count as missed", async () => {
    const { body: p } = await lock();
    await db.query(`insert into modes (kind, starts_on, ends_on) values ('away', '2027-01-05', '2027-01-20')`);
    at("2027-01-16");
    const v = await view(p.goal.id);
    expect(v.today).toMatchObject({ missed: 0, paused: true, isGoalDay: false });
    expect(v.ask).toBeNull();
  });

  it("changes in the open: each move does what it said, and is kept with the reason", async () => {
    const { body: p } = await lock();
    const id = p.goal.id;
    const line = (k: string, v: any) => v.options.find((o: any) => o.kind === k).line;
    expect(line("fewer_days", p)).toContain("2 days a week");
    let v = (await call(`/v1/paths/${id}/change`, { kind: "fewer_days", reason: "New job" })).body;
    expect(v.days).toHaveLength(2);
    expect((await db.query<{ days: string[] }>(`select days from routines where goal_id = $1`, [id]))[0]!.days).toHaveLength(2);
    expect(v.changes).toMatchObject([{ kind: "fewer_days", reason: "New job", on: "2027-01-04" }]);
    const before = v.milestones.map((m: any) => m.due);
    await call(`/v1/paths/${id}/change`, { kind: "later", had: 1 });
    v = (await call(`/v1/paths/${id}/change`, { kind: "later", had: 1 })).body;
    expect(v.changes).toHaveLength(2);
    expect(v.milestones[0].due > before[0]).toBe(true);
    expect(v.milestones[1].due > before[1]).toBe(true);
    coach.split = async (i) => { expect(i.step).toBe("Fold one sheet into a blank zine"); return { out: [{ title: "Find a sheet of paper", minutes: 2, times: 1 }, { title: "Fold it", minutes: 8, times: 1 }], model: "claude-haiku-4-5", usage: null }; };
    v = (await call(`/v1/paths/${id}/change`, { kind: "smaller" })).body;
    expect(v.step).toMatchObject({ title: "Find a sheet of paper", of: 4 });
    expect(await itemTitle(p.itemId)).toBe("Find a sheet of paper");
    expect(v.changes).toHaveLength(3);
  });

  it("asks before it calls a milestone reached, plans the next stretch from there, and finishes the goal", async () => {
    const { body: p } = await lock();
    const id = p.goal.id;
    for (let i = 0; i < 4; i++) await call(`/v1/paths/${id}/tick`, { kind: "step" });
    let v = await view(id);
    expect(v.state).toBe("check");
    expect((await call(`/v1/paths/${id}/tick`, { kind: "step" })).status).toBe(409);
    // Not yet: a few more steps.
    v = (await call(`/v1/paths/${id}/steps`, { steps: [...v.milestones[0].steps, { title: "Redo page two", minutes: 25, times: 1 }] }, "PUT")).body;
    expect(v).toMatchObject({ state: "step", step: { title: "Redo page two", nth: 4, of: 4 } });
    await call(`/v1/paths/${id}/tick`, { kind: "step" });
    const yes = { milestoneId: v.currentId };
    await call(`/v1/paths/${id}/reached`, yes);
    let r = (await call(`/v1/paths/${id}/reached`, yes)).body; // sent twice, counted once
    expect(r).toMatchObject({ finished: false, path: { state: "plan" } });
    expect(await itemTitle(p.itemId)).toBe("Plan the next stretch: Ten copies printed");
    let seen: any;
    coach.next = async (i) => { seen = i; return { out: [{ title: "Print one test copy", minutes: 20, times: 1 }], model: "claude-sonnet-5", usage: null }; };
    const n = await call(`/v1/paths/${id}/next`, {});
    expect(seen).toMatchObject({ milestone: { title: "Ten copies printed" }, reached: ["Two zine pages drawn"] });
    expect(seen.done).toContain("Draw a page (2 times)");
    v = (await call(`/v1/paths/${id}/steps`, { steps: n.body.steps }, "PUT")).body;
    expect(v.step.title).toBe("Print one test copy");
    // Already there, without doing the steps, is fine.
    r = (await call(`/v1/paths/${id}/reached`, {})).body;
    expect(r).toMatchObject({ finished: true, path: { status: "done", goal: { status: "done" } } });
    expect(await db.query(`select 1 from routines where goal_id = $1 and status = 'active'`, [id])).toHaveLength(0);
    expect(await db.query(`select 1 from items where goal_id = $1 and type = 'moment'`, [id])).toHaveLength(2);
    expect((await call("/v1/paths")).body.paths).toHaveLength(0);
    expect((await call("/v1/today")).body.paths).toHaveLength(0);
  });

  it("stops ringing when the goal is dropped elsewhere, and can be brought back when only the reminder was stopped", async () => {
    const { body: p } = await lock();
    await call(`/v1/items/${p.itemId}/status`, { action: "drop" });
    let v = await view(p.goal.id);
    expect(v.reminder).toBe(false);
    v = (await call(`/v1/paths/${p.goal.id}/restart`, {})).body;
    expect(v).toMatchObject({ reminder: true, days: ["mon", "wed", "fri"], step: { title: "Fold one sheet into a blank zine" } });
    expect(await itemTitle(v.itemId)).toBe("Fold one sheet into a blank zine");
    await call(`/v1/goals/${p.goal.id}/close`, { status: "dropped" });
    expect((await view(p.goal.id)).status).toBe("stopped");
    expect(await db.query(`select 1 from routines where goal_id = $1 and status = 'active'`, [p.goal.id])).toHaveLength(0);
  });

  it("tells Magnus and the goal check where it stands, and says what was done, not what's next", async () => {
    const { body: p } = await lock();
    await doneRecurring(db, p.itemId, now);
    const text = describeContext(await chatContext(db, { today: "2027-01-04", timeZone: TZ, now }));
    expect(text).toContain("locked in: milestone 1 of 2");
    expect(text).toContain("done today: Fold one sheet");
    const review = await gatherReview(db, { today: "2027-01-05", timeZone: TZ, windowDays: 7 });
    expect(review.goals.find((g) => g.id === p.goal.id)!.path).toContain("milestone 1 of 2");
  });
});

describe("with the New Year journey", () => {
  const finish = (goals: unknown[], key = "finish-key-1") => call("/v1/year/finish", { finishKey: key, year: 2027, word: "Make", lookBack: {}, closeGoals: [], goals });
  it("its steady action becomes the daily step, not a second reminder, and going through again leaves the promise alone", async () => {
    const done = await finish([{ pillar: "joy", title: "Make a zine", why: "I miss drawing", measure: "", milestones: ["Pages drawn"], habit: { action: "Draw something", every: "week", on: ["mon", "wed"] }, minimum: "Doodle", failSafe: null }]);
    expect(done.status).toBeLessThan(300);
    const goal = done.body.goals[0];
    const { body: p } = await lock({ goal: { id: goal.id, pillar: "joy", title: "Make a zine", due: "2027-03-31" } });
    expect(p.itemId).toBe(goal.habitItemId);
    expect(await db.query(`select 1 from routines where goal_id = $1 and status = 'active'`, [goal.id])).toHaveLength(1);
    await finish([{ id: goal.id, pillar: "joy", title: "Make a zine", milestones: ["Other"], habit: { action: "Draw something", every: "day" }, minimum: "Other", failSafe: null }], "finish-key-2");
    expect(await db.query(`select 1 from routines where goal_id = $1 and status = 'active'`, [goal.id])).toHaveLength(1);
    const [g] = await db.query<any>(`select * from goals where id = $1`, [goal.id]);
    expect(g.minimum).toBe("Doodle for two minutes");
    expect(g.milestones).toEqual(["Two zine pages drawn", "Ten copies printed"]);
  });
});
