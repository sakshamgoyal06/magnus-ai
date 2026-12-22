import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanBreakdown, type YearCoach } from "../ai/newYear.js";
import { createApp } from "../app.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { journeyYear, longestRun, shouldOffer, type YearReview } from "../domain/newYear.js";
import { clearStockCache, fallbackQueries, stockPictures, toPicture } from "../domain/stockPictures.js";

const TOKEN = "test-token-that-is-long-enough-123";
let db: ScopedDb;
let server: Server;
let base: string;
let now = new Date("2026-12-20T04:00:00Z");
let coach: YearCoach | null;

async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` };
  if (init.json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(base + path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  return { status: res.status, body: await res.json() as any };
}

async function goal(pillar: string, title: string) {
  return (await call("/v1/goals", { method: "POST", json: { pillar, title } })).body;
}

beforeEach(async () => {
  db = await createTestDb();
  now = new Date("2026-12-20T04:00:00Z");
  coach = null;
  const app = createApp({
    db: db.root, brain: { async process() { return { invalid: 0, reply: null, actions: [] }; } } as never,
    journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN,
    timeZone: "Asia/Kolkata", now: () => now,
    stockPictures: async (q) => [{ id: "p1", thumb: "https://t/1", url: "https://u/1", title: q[0] ?? null, credit: "Ana", license: "CC BY 4.0", landing: null }],
    yearCoach: { breakdown: (i) => coach ? coach.breakdown(i) : Promise.resolve({ breakdown: null, model: null, usage: null }) },
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

describe("New Year journey rules", () => {
  it("is offered from 15 Dec to 31 Jan, for the year being planned", () => {
    expect(journeyYear("2026-12-14")).toBeNull();
    expect(journeyYear("2026-12-15")).toBe(2027);
    expect(journeyYear("2027-01-31")).toBe(2027);
    expect(journeyYear("2027-02-01")).toBeNull();
  });

  it("stops offering once done or skipped, and waits out a Later", () => {
    const r = (x: Partial<YearReview>) => ({ status: "started", snoozed_until: null, ...x }) as YearReview;
    expect(shouldOffer(null, "2026-12-20")).toBe(true);
    expect(shouldOffer(r({ snoozed_until: "2026-12-21" }), "2026-12-20")).toBe(false);
    expect(shouldOffer(r({ snoozed_until: "2026-12-21" }), "2026-12-21")).toBe(true);
    expect(shouldOffer(r({ status: "done" }), "2026-12-21")).toBe(false);
    expect(shouldOffer(r({ status: "skipped" }), "2026-12-21")).toBe(false);
  });

  it("counts the longest run of days", () => {
    expect(longestRun(["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-05", "2026-01-06"])).toBe(3);
    expect(longestRun([])).toBe(0);
  });

  it("tidies Magnus's breakdown", () => {
    const b = cleanBreakdown({
      measure: "Run a 10k under 55 min.", milestones: ["Q1: 5k without stopping", "Q2 - 8k", "Q3: 10k", "Q4: 10k under 55", "extra"],
      habit: { action: "Run 3 km.", every: "week", on: ["mon", "wed", "fri", "mon"] }, minimum: "Put on shoes and walk 5 min.",
      failSafe: { if: "If I miss two days", then: "I'll run first thing next morning." },
    });
    expect(b.milestones).toEqual(["5k without stopping", "8k", "10k", "10k under 55"]);
    expect(b.habit).toEqual({ action: "Run 3 km", every: "week", on: ["mon", "wed", "fri"] });
    expect(b.failSafe).toEqual({ if: "I miss two days", then: "run first thing next morning" });
  });
});

describe("New Year journey API", () => {
  it("offers the journey with the year in numbers, then Later hides it until tomorrow", async () => {
    await goal("health", "Run a half marathon");
    const s = await call("/v1/year/journey");
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ year: 2027, closing: 2026, offer: true });
    expect(s.body.stats).toMatchObject({ year: 2026, captures: 0, longestStreak: 0 });
    expect(s.body.goals).toHaveLength(1);

    await call("/v1/year/snooze", { method: "POST", json: { year: 2027, kind: "later" } });
    expect((await call("/v1/year/journey")).body.offer).toBe(false);
    now = new Date("2026-12-21T04:00:00Z");
    expect((await call("/v1/year/journey")).body.offer).toBe(true);

    await call("/v1/year/snooze", { method: "POST", json: { year: 2027, kind: "skip" } });
    expect((await call("/v1/year/journey")).body.offer).toBe(false);
  });

  it("is not offered outside the window unless opened from Goals", async () => {
    now = new Date("2027-03-10T04:00:00Z");
    expect((await call("/v1/year/journey")).body).toMatchObject({ year: null, offer: false });
    expect((await call("/v1/year/journey?force=1")).body).toMatchObject({ year: 2027, closing: 2026 });
  });

  it("falls back to no breakdown when Magnus isn't there, and passes his on when he is", async () => {
    const none = await call("/v1/year/breakdown", { method: "POST", json: { pillar: "health", title: "Run a 10k", year: 2027 } });
    expect(none.body.breakdown).toBeNull();
    coach = { async breakdown() {
      return { breakdown: { measure: "10k under 55", milestones: ["5k", "8k", "10k", "10k fast"], habit: { action: "Run 3 km", every: "week", on: ["mon"] }, minimum: "Walk 5 min", failSafe: { if: "I miss two days", then: "run before work" } }, model: "claude-haiku-5-5", usage: { input: 10, output: 10 } };
    } };
    const some = await call("/v1/year/breakdown", { method: "POST", json: { pillar: "health", title: "Run a 10k", year: 2027 } });
    expect(some.body.breakdown.minimum).toBe("Walk 5 min");
  });

  it("saves the year: closes, keeps and levels up goals, makes repeating actions, a new season and the review, once", async () => {
    const keep = await goal("wealth", "Ship LifeOS 1.0");
    const grow = await goal("health", "Run a 5k");
    const drop = await goal("wisdom", "Learn French");
    const body = {
      finishKey: "finish-2027-abc", year: 2027, word: "Build", lookBack: { rating: 7, wins: ["Shipped the app", " "], lessons: ["Less is more"], leave: ["Doomscrolling"] },
      letter: "Dear me, did you ship it?",
      closeGoals: [{ id: drop.id, status: "dropped" }],
      goals: [
        { id: keep.id, pillar: "wealth", title: "Ship LifeOS 1.0 to 100 users", milestones: ["Beta", "50 users", "Paid plan", "100 users"],
          habit: { action: "Build for 1 hour", every: "weekday", time: "07:00" }, minimum: "Open the code for 2 min", failSafe: { if: "I miss two days", then: "do 15 min before breakfast" } },
        { builtOn: grow.id, pillar: "health", title: "Run a 10k under 55 min", habit: { action: "Run 3 km", every: "week", on: ["mon", "wed", "fri"] }, minimum: "Walk 5 min" },
        { pillar: "joy", title: "Ladakh road trip" },
      ],
    };
    const res = await call("/v1/year/finish", { method: "POST", json: body });
    expect(res.status).toBe(200);
    expect(res.body.goals).toHaveLength(3);
    expect(res.body.goals[0].id).toBe(keep.id);
    expect(res.body.goals[0].habitItemId).toBeTruthy();
    expect(res.body.goals[2].habitItemId).toBeNull();

    const [kept] = await db.query<any>(`select * from goals where id = $1`, [keep.id]);
    expect(kept).toMatchObject({ status: "focus", year: 2027, minimum: "Open the code for 2 min", title: "Ship LifeOS 1.0 to 100 users" });
    expect(kept.milestones).toEqual(["Beta", "50 users", "Paid plan", "100 users"]);
    expect(kept.fail_safe).toEqual({ if: "I miss two days", then: "do 15 min before breakfast" });
    expect(kept.habit.item_id).toBe(res.body.goals[0].habitItemId);

    const [grown] = await db.query<any>(`select status from goals where id = $1`, [grow.id]);
    expect(grown.status).toBe("done");
    const [newRun] = await db.query<any>(`select * from goals where id = $1`, [res.body.goals[1].id]);
    expect(newRun).toMatchObject({ built_on: grow.id, status: "focus" });
    const [dropped] = await db.query<any>(`select status from goals where id = $1`, [drop.id]);
    expect(dropped.status).toBe("dropped");

    const reps = await db.query<any>(`select rule from comebacks where kind = 'recurring' and status = 'active'`);
    expect(reps).toHaveLength(2);
    expect(reps.map((r) => r.rule.every).sort()).toEqual(["week", "weekday"]);
    const [habitItem] = await db.query<any>(`select * from items where id = $1`, [res.body.goals[0].habitItemId]);
    expect(habitItem.notes).toContain("Minimum: Open the code for 2 min");

    const season = (await call("/v1/season")).body.season;
    expect(season.north_star).toBe("2027: Build");
    expect(season.pillar_order.slice(0, 3)).toEqual(["wealth", "health", "joy"]);
    expect(season.non_negotiables.map((n: any) => n.title)).toEqual(["Open the code for 2 min", "Walk 5 min"]);

    const after = (await call("/v1/year/journey")).body;
    expect(after.offer).toBe(false);
    expect(after.review).toMatchObject({ status: "done", word: "Build", letter_open_on: "2027-12-15" });
    expect(after.review.look_back.wins).toEqual(["Shipped the app"]);

    // A retried Save gives the same answer and makes nothing new.
    const again = await call("/v1/year/finish", { method: "POST", json: body });
    expect(again.body).toEqual(res.body);
    expect(await db.query(`select id from items where goal_id is not null and type = 'todo'`)).toHaveLength(2);

    // Next December, the letter comes back.
    now = new Date("2027-12-16T04:00:00Z");
    const next = (await call("/v1/year/journey")).body;
    expect(next).toMatchObject({ year: 2028, offer: true });
    expect(next.letter).toMatchObject({ text: "Dear me, did you ship it?", year: 2027 });
  });
});

describe("Stock pictures for a goal", () => {
  it("searches the goal's own words when Magnus gave none", () => {
    expect(fallbackQueries("Run 1 full round of Agara lake", "health")).toEqual(["run agara lake", "fitness outdoors"]);
  });

  it("keeps landscape, safe pictures with their credit, across queries without repeats", async () => {
    clearStockCache();
    const calls: string[] = [];
    const fetch = async (url: string) => {
      calls.push(url);
      const results = url.includes("lake")
        ? [{ id: "a", url: "https://x/a.jpg", thumbnail: "https://x/a_t.jpg", creator: "Ana", license: "by", license_version: "4.0", width: 1600, height: 900 },
           { id: "b", url: "https://x/b.jpg", width: 600, height: 900 }, { id: "c", url: "https://x/c.jpg", mature: true }]
        : [{ id: "a", url: "https://x/a.jpg", width: 1600, height: 900 }, { id: "d", url: "https://x/d.jpg", license: "cc0", width: 1200, height: 800 }];
      return { ok: true, status: 200, async json() { return { results }; } };
    };
    const pics = await stockPictures(["lake run", "sunrise trail"], { fetch });
    expect(pics.map((p) => p.id)).toEqual(["a", "d"]);
    expect(pics[0]).toMatchObject({ credit: "Ana", license: "CC BY 4.0", thumb: "https://x/a_t.jpg" });
    expect(pics[1]!.license).toBe("CC0");
    expect(calls[0]).toContain("q=lake%20run");
    // Cached: the same search doesn't go out again.
    await stockPictures(["lake run"], { fetch });
    expect(calls).toHaveLength(2);
    expect(toPicture({ id: "x" })).toBeNull();
  });

  it("serves pictures for a goal, and Magnus's breakdown carries searches", async () => {
    const res = await call("/v1/year/pictures", { method: "POST", json: { pillar: "health", title: "Run a 10k", queries: ["finish line race"] } });
    expect(res.status).toBe(200);
    expect(res.body.pictures[0]).toMatchObject({ id: "p1", title: "finish line race" });
    const b = cleanBreakdown({
      measure: "m", milestones: ["a"], habit: { action: "Run", every: "day", on: null }, minimum: "Walk", failSafe: { if: "x", then: "y" },
      pictureQueries: ["Finish line race.", "finish line race", "sunrise trail", "mountain", "extra"],
    });
    expect(b.pictureQueries).toEqual(["Finish line race", "sunrise trail", "mountain"]);
  });
});

describe("Last time, for a goal carried on", () => {
  it("tells Magnus what happened with the old goal, and passes on what worked and what didn't", async () => {
    const old = await goal("health", "Lose 7 kgs");
    await db.query(`insert into items (type, title, goal_id, status, completed_at) values ('todo', 'Gym Monday', $1, 'done', now())`, [old.id]);
    await db.query(`insert into items (type, title, goal_id, status, due_date) values ('todo', 'Log food', $1, 'active', '2026-11-01')`, [old.id]);
    let seen: string[] | undefined;
    coach = { async breakdown(i) {
      seen = i.history;
      return { breakdown: { measure: "10k", milestones: ["a", "b", "c", "d"], habit: { action: "Run", every: "day", on: null }, minimum: "Walk", failSafe: { if: "x", then: "y" },
        lastTime: { worked: ["Gym on Mondays stuck"], didnt: ["Food logging slipped"] } }, model: "claude-haiku-5-5", usage: { input: 1, output: 1 } };
    } };
    const res = await call("/v1/year/breakdown", { method: "POST", json: { pillar: "health", title: "Run a 10k", year: 2027, fromGoalId: old.id } });
    expect(res.body.breakdown.lastTime).toEqual({ worked: ["Gym on Mondays stuck"], didnt: ["Food logging slipped"] });
    expect(seen?.[0]).toContain("Lose 7 kgs");
    expect(seen?.[1]).toContain("1 done, 1 still open (1 past their day)");
    expect(seen?.join("\n")).toContain("slipped or dropped: Log food");

    // A new goal sends no history.
    await call("/v1/year/breakdown", { method: "POST", json: { pillar: "health", title: "Run a 10k", year: 2027 } });
    expect(seen).toBeUndefined();
  });
});
