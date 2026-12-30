import { beforeEach, describe, expect, it } from "vitest";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { runUserJobs } from "../jobs.js";
import { chatContext, describeContext } from "./chatContext.js";
import { describeHealth, fetchHealthSummary, healthDue, healthToken, readHealthSummary, syncHealth, type FetchFn, type HealthSummary } from "./health.js";
import { setHealthScore } from "./today.js";

const TODAY = "2026-12-21";
const cfg = { url: "https://health.example/", token: "mgt_test" };

// Made-up numbers in the health app's summary shape (lifeosSummary.ts there).
function summary(over: Partial<HealthSummary> = {}): HealthSummary {
  return {
    version: 1,
    today: TODAY,
    status: {
      score: 82, onTrack: true, isTrainingDay: true,
      week: { onTrackDays: 3, goal: 5, mostMissed: "Protein" },
      logging: { lastLogDate: TODAY, daysSinceLog: 0 },
      pauses: [],
      recentSkips: [{ date: "2026-12-20", label: "Swim", reason: "work ran late" }],
    },
    targets: { calories: 2200, proteinG: 150, steps: 8000, trainingDays: [1, 3, 5] },
    routine: [{ label: "Gym", days: [1, 3, 5], startTime: "07:00" }],
    body: { latest: { date: "2026-12-02", weightKg: 81.2, bodyFatPct: null }, weights: [{ date: "2026-11-25", weightKg: 82 }, { date: "2026-12-02", weightKg: 81.2 }] },
    goal: { deadline: "2027-03-01", daysLeft: 70, metrics: [{ label: "Weight", unit: "kg", latest: 81.2, target: 76, pace: "on_pace" }] },
    days: [
      { date: "2026-12-20", score: 40, onTrack: false, flag: "unlogged", readings: { steps: 3000 }, checks: [{ label: "Meals logged", met: false }] },
      {
        date: TODAY, score: 82, onTrack: true, flag: null,
        readings: { steps: 9100, sleepMinutes: 412, restingHr: 58 },
        food: { calories: 1800, proteinG: 140, meals: [{ slot: "breakfast", text: "3 eggs and toast" }] },
        checks: [{ label: "Protein", met: true }, { label: "Steps", met: true }],
        routine: [{ label: "Gym", state: "done", detail: "Logged" }],
        workouts: [{ title: "Push", durationMin: 60, prs: 1, exercises: [{ name: "Bench press", top: "80 kg × 6" }] }],
      },
    ],
    ...over,
  };
}

const answering = (status: number, body: unknown, seen: { url?: string; auth?: string } = {}): FetchFn =>
  async (url, init) => {
    seen.url = url;
    seen.auth = init?.headers?.authorization;
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };

describe("health app link", () => {
  let db: ScopedDb;
  beforeEach(async () => { db = await createTestDb(); });

  it("asks the summary endpoint with the token", async () => {
    const seen: { url?: string; auth?: string } = {};
    const s = await fetchHealthSummary(cfg, answering(200, summary(), seen));
    expect(seen).toEqual({ url: "https://health.example/api/health/lifeos/summary", auth: "Bearer mgt_test" });
    expect(s.today).toBe(TODAY);
  });

  it("names a refused token and a body that isn't a summary", async () => {
    await expect(fetchHealthSummary(cfg, answering(403, { error: "token_scope" }))).rejects.toThrow(/refused the token/);
    await expect(fetchHealthSummary(cfg, answering(500, {}))).rejects.toThrow(/answered 500/);
    await expect(fetchHealthSummary(cfg, answering(200, { hello: 1 }))).rejects.toThrow(/isn't a summary/);
  });

  it("keeps the copy, sets today's health score, and waits 30 minutes", async () => {
    expect(await healthDue(db)).toBe(true);
    await syncHealth(db, cfg, TODAY, answering(200, summary()));
    const kept = await readHealthSummary(db);
    expect(kept?.summary?.status?.score).toBe(82);
    expect(kept?.error).toBeNull();
    const [log] = await db.query<{ health_score: number; score_source: string; day_mode: string }>(`select health_score, score_source, day_mode from day_log where day = $1`, [TODAY]);
    expect(log).toEqual({ health_score: 82, score_source: "health_app", day_mode: "push" });
    expect(await healthDue(db)).toBe(false);
    expect(await healthDue(db, new Date(Date.now() + 31 * 60_000))).toBe(true);
  });

  it("doesn't set a score from a summary for another day", async () => {
    await syncHealth(db, cfg, "2026-12-22", answering(200, summary()));
    expect(await db.query(`select 1 from day_log`)).toEqual([]);
  });

  it("a paused plan is no score, not a score of 0", async () => {
    // Before the pause was noticed the 0 was saved as a low-energy day; a score they tapped is theirs.
    await setHealthScore(db, TODAY, 0, "health_app");
    await setHealthScore(db, "2026-12-20", 30, "tap");
    const s = summary();
    const paused = summary({
      status: { ...s.status, score: 0, onTrack: false, logging: { lastLogDate: "2026-12-18", daysSinceLog: 3 }, pauses: [{ scope: "all", reason: "travel", endDate: "2027-01-04" }] },
      days: [{ date: "2026-12-20", score: 0, flag: "paused" }, { date: TODAY, score: 0, onTrack: false, flag: "paused", readings: { steps: 12000 } }],
    });
    await syncHealth(db, cfg, TODAY, answering(200, paused));
    const days = await db.query(`select day::text, health_score, score_source, day_mode from day_log order by day`);
    expect(days).toEqual([
      { day: "2026-12-20", health_score: 30, score_source: "tap", day_mode: "recover" },
      { day: TODAY, health_score: null, score_source: null, day_mode: null },
    ]);
    const kept = (await readHealthSummary(db))!.summary!;
    expect(kept.status?.score).toBeUndefined();
    expect(kept.days?.map((d) => d.score)).toEqual([null, null]);
    for (const text of [describeHealth(kept, new Date().toISOString())!, describeHealth(paused, new Date().toISOString())!]) {
      expect(text).toContain("plan is paused, so there is no score today");
      expect(text).toContain("12,000 steps, plan paused");
      expect(text).not.toMatch(/score 0|0\/100|no food logged/);
    }
    // The plan starts again: the score counts again.
    await syncHealth(db, cfg, TODAY, answering(200, summary()));
    expect((await db.query<{ day_mode: string }>(`select day_mode from day_log where day = $1`, [TODAY]))[0]!.day_mode).toBe("push");
  });

  it("keeps the old copy and the error when a fetch fails", async () => {
    await syncHealth(db, cfg, TODAY, answering(200, summary()));
    await expect(syncHealth(db, cfg, TODAY, answering(502, {}))).rejects.toThrow();
    const kept = await readHealthSummary(db);
    expect(kept?.summary?.today).toBe(TODAY);
    expect(kept?.error).toMatch(/502/);
  });

  it("gives Magnus today, the week, body and goal in a few lines, with no advice", () => {
    const text = describeHealth(summary(), new Date().toISOString())!;
    expect(text).toContain("Never give diet, training or medical advice");
    expect(text).toContain("today's health score 82/100, on track; a training day; 3 of 5 on-track days this week (most missed: Protein)");
    expect(text).toContain("Daily targets: 2200 kcal, 150 g protein, 8000 steps.");
    expect(text).toContain("Weekly routine: Gym Mon/Wed/Fri 07:00.");
    expect(text).toContain("- 2026-12-20: score 40, 3,000 steps, no food logged");
    expect(text).toMatch(/2026-12-21 \(today\): score 82 \(on track\), 9,100 steps, slept 6h 52m, resting HR 58, 1800 kcal, 140 g protein, ate breakfast: 3 eggs and toast, trained "Push" 60 min, 1 PR \(Bench press 80 kg × 6\)/);
    expect(text).toContain("Today's routine: Gym done (Logged).");
    expect(text).toContain("Skipped this week: 2026-12-20 Swim (work ran late).");
    expect(text).toContain("Weight 81.2 kg on 2026-12-02 (was 82 kg on 2026-11-25).");
    expect(text).toContain("Health goal by 2027-03-01 (70 days left): Weight 81.2 → 76 kg (on pace).");
    expect(text.length).toBeLessThan(2500);
  });

  it("says when the copy is old", () => {
    expect(describeHealth(summary(), "2026-12-20T00:00:00.000Z", new Date("2026-12-21T10:00:00Z"))).toContain("may be out of date");
    expect(describeHealth(null, null)).toBeNull();
  });

  it("puts the health lines into Magnus's chat context", async () => {
    expect((await chatContext(db, { today: TODAY, timeZone: "Asia/Kolkata" })).health).toBeNull();
    await syncHealth(db, cfg, TODAY, answering(200, summary()));
    const c = await chatContext(db, { today: TODAY, timeZone: "Asia/Kolkata" });
    expect(describeContext(c)).toContain("From their Magnus Health app");
  });

  it("syncs with each person's own token, the owner's env token as fallback, and skips people without one", async () => {
    const seen: string[] = [];
    const fetchFn: FetchFn = async (_url, init) => { seen.push(init?.headers?.authorization ?? ""); return { ok: false, status: 503, json: async () => ({}) }; };
    const u = { id: db.userId, time_zone: "Asia/Kolkata", is_owner: false };
    // An empty journaler: on a Sunday evening the weekly note runs too, and has nothing to call.
    const deps = { journaler: {} as never, google: null, mail: null, health: { url: cfg.url, ownerToken: "mgt_owner", fetchFn } };
    // No token, not the owner: nothing.
    await runUserJobs(db.root, u, deps, new Date("2026-12-21T06:00:00Z"));
    expect(seen).toEqual([]);
    // The owner without their own token: the env token.
    await runUserJobs(db.root, { ...u, is_owner: true }, deps, new Date("2026-12-21T06:00:00Z"));
    expect(seen).toEqual(["Bearer mgt_owner"]);
    // Their own token wins, after the 30-minute wait (a failed try waits too).
    await db.query(`update health_summaries set token = 'mgt_mine'`);
    await runUserJobs(db.root, u, deps, new Date("2026-12-21T06:10:00Z"));
    expect(seen).toHaveLength(1);
    await runUserJobs(db.root, u, deps, new Date(Date.now() + 31 * 60_000));
    expect(seen).toEqual(["Bearer mgt_owner", "Bearer mgt_mine"]);
    expect(await healthToken(db)).toBe("mgt_mine");
  });

  it("only takes a health app token", async () => {
    await expect(db.query(`insert into health_summaries (token) values ('not-a-token')`)).rejects.toThrow();
  });
});
