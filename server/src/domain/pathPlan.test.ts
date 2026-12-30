import { describe, expect, it } from "vitest";
import { cleanPlan } from "../ai/path.js";
import { builtInPlan, countIn } from "./pathBuiltIn.js";
import {
  currentStep, goalDays, hardestDay, layOut, missedInARow, nthGoalDay, pace, pushFrom, roomyDue, stateOf, strip, type Milestone, type Tick,
} from "./pathPlan.js";

const MWF = ["mon", "wed", "fri"] as const;
const days = [...MWF] as any;
const none = new Set<string>();
const step = (id: string, times = 1) => ({ id, title: id, minutes: 20, times });
const ms = (id: string, sessions: number, steps = [] as ReturnType<typeof step>[], due = "2027-01-29"): Milestone => ({ id, title: id, proof: null, due, sessions, steps, reached_on: null });
const tick = (step_id: string, day: string, kind: "step" | "small" = "step"): Tick => ({ step_id, day, kind, source: "tick", title: step_id });

// 2027-01-04 is a Monday.
describe("goal days", () => {
  it("counts them, both ends included, without the days a mode covered", () => {
    expect(goalDays(days, "2027-01-04", "2027-01-10")).toBe(3);
    expect(goalDays(days, "2027-01-04", "2027-01-18")).toBe(7);
    expect(goalDays(days, "2027-01-05", "2027-01-05")).toBe(0);
    expect(goalDays(days, "2027-01-10", "2027-01-04")).toBe(0);
    expect(goalDays(days, "2027-01-04", "2027-01-10", new Set(["2027-01-05", "2027-01-06"]))).toBe(2);
  });
  it("finds the nth one, and agrees with the count", () => {
    expect(nthGoalDay(days, "2027-01-04", 1)).toBe("2027-01-04");
    expect(nthGoalDay(days, "2027-01-05", 1)).toBe("2027-01-06");
    for (let n = 1; n < 40; n++) expect(goalDays(days, "2027-01-05", nthGoalDay(days, "2027-01-05", n))).toBe(n);
  });
});

describe("laying a plan out", () => {
  it("leaves slack, never past the date asked for when it fits", () => {
    const f = layOut([ms("a", 4), ms("b", 6)], days, "2027-01-04", "2027-12-31");
    expect(f.fits).toBe(true);
    // Plenty of time: 1.5 times the work and done early, not stretched over the year.
    expect(f.milestones.map((m) => m.due)).toEqual([nthGoalDay(days, "2027-01-04", 6), nthGoalDay(days, "2027-01-04", 15)]);
    const tight = layOut([ms("a", 4), ms("b", 6)], days, "2027-01-04", "2027-01-29");
    expect(tight.available).toBe(12);
    expect(tight.lands <= "2027-01-29").toBe(true);
  });
  it("says so when it doesn't fit, with the days a week that would", () => {
    const f = layOut([ms("a", 10), ms("b", 10)], days, "2027-01-04", "2027-01-31");
    expect(f).toMatchObject({ fits: false, available: 12, needed: 20, needDays: 5 });
    expect(f.lands > "2027-01-31").toBe(true);
    expect(layOut([ms("a", 100)], days, "2027-01-04", "2027-01-31").needDays).toBeNull();
  });
  it("moves the current milestone and all later ones by as much", () => {
    const out = pushFrom([{ ...ms("a", 1), reached_on: "2027-01-05", due: "2027-01-06" }, ms("b", 1, [], "2027-01-20"), ms("c", 1, [], "2027-02-20")], "2027-01-27");
    expect(out.map((m) => m.due)).toEqual(["2027-01-06", "2027-01-27", "2027-02-27"]);
    expect(goalDays(days, "2027-01-04", roomyDue(8, days, "2027-01-04"))).toBe(10);
  });
});

describe("how it's going", () => {
  const m = ms("a", 0, [step("s1"), step("s2", 3)], "2027-01-15"); // six goal days, four goes
  it("a missed day uses a spare day; the step stays the same", () => {
    expect(pace(m, days, [], "2027-01-04", none)).toMatchObject({ spare: 2, left: 4, lands: "2027-01-11" });
    expect(pace(m, days, [], "2027-01-05", none).spare).toBe(1);
    expect(currentStep(m, [])?.id).toBe("s1");
    expect(pace(m, days, [], "2027-01-11", none).spare).toBe(-1);
  });
  it("the small version keeps the day but not the count", () => {
    const log = [tick("s1", "2027-01-04", "small")];
    expect(currentStep(m, log)?.id).toBe("s1");
    expect(pace(m, days, log, "2027-01-04", none).spare).toBe(1);
    expect(missedInARow(days, log, "2027-01-01", "2027-01-06", none)).toBe(0);
  });
  it("counts misses in a row, not days off, vacation or the day it was locked", () => {
    expect(missedInARow(days, [], "2027-01-04", "2027-01-09", none)).toBe(2);
    expect(missedInARow(days, [], "2027-01-04", "2027-01-09", new Set(["2027-01-06"]))).toBe(1);
    expect(missedInARow(days, [tick("s1", "2027-01-06")], "2027-01-01", "2027-01-09", none)).toBe(1);
  });
  it("goes step, check, plan, finished", () => {
    const done = [tick("s1", "2027-01-04"), tick("s2", "2027-01-06"), tick("s2", "2027-01-08"), tick("s2", "2027-01-11")];
    expect(stateOf([m, ms("b", 5)], [])).toBe("step");
    expect(stateOf([m, ms("b", 5)], done)).toBe("check");
    expect(stateOf([{ ...m, reached_on: "2027-01-11" }, ms("b", 5)], done)).toBe("plan");
    expect(stateOf([{ ...m, reached_on: "2027-01-11" }], done)).toBe("finished");
  });
  it("knows the day that goes worst, and the last two weeks", () => {
    const log = [tick("s1", "2027-01-06"), tick("s2", "2027-01-08", "small"), tick("s2", "2027-01-13")];
    expect(hardestDay(days, log, "2027-01-03", "2027-01-14", none)).toBe("mon");
    expect(hardestDay(days, log, "2027-01-05", "2027-01-09", none)).toBeNull();
    expect(strip(days, log, "2027-01-03", "2027-01-15", none).slice(-12)).toEqual(
      ["missed", "off", "step", "off", "small", "off", "off", "missed", "off", "step", "off", "ahead"]);
  });
});

describe("the written plan", () => {
  it("is held to the rules: a short first step, counts that add up, plain if-thens", () => {
    const p = cleanPlan({
      milestones: [
        { title: "First draft exists.", proof: "It opens", sessions: 99, steps: [{ title: "List ten people.", minutes: 45, times: 1 }, { title: "Write", minutes: 90, times: 3 }] },
        { title: "Sent", proof: "Reply", sessions: 8, steps: [{ title: "too early", minutes: 5, times: 1 }] },
      ],
      small: "Open the file.", obstacles: [{ if: "If I'm tired", then: "I'll do the small one" }],
    }, 30)!;
    expect(p.milestones[0]).toMatchObject({ title: "First draft exists", sessions: 4, steps: [{ title: "List ten people", minutes: 15 }, { minutes: 30, times: 3 }] });
    expect(p.milestones[1]).toMatchObject({ sessions: 8, steps: [] });
    expect(p.obstacles[0]).toEqual({ if: "I'm tired", then: "do the small one" });
    expect(cleanPlan({ milestones: [{ title: "x", proof: "", sessions: 3, steps: [] }], small: "y", obstacles: [] }, 30)).toBeNull();
  });
  it("has a built-in one that counts things and always fits", () => {
    expect(countIn("Read 12 books")).toMatchObject({ n: 12, after: "books" });
    expect(countIn("Run a 10k by March")).toBeNull();
    expect(countIn("Lose 5 kg in 12 weeks")).toMatchObject({ n: 5 });
    const p = builtInPlan({ title: "Read 12 books" }, { sessions: 100, minutes: 30 });
    expect(p.milestones.map((m) => m.title)).toEqual(["First book finished", "4 books finished", "8 books finished", "Read 12 books"]);
    expect(p.milestones.map((m) => m.measure)).toEqual([1, 4, 8, 12].map((at) => ({ track: "read", at })));
    for (const sessions of [1, 6, 20, 300]) {
      const q = builtInPlan({ title: "Publish a zine", milestones: ["Draft", "Printed"] }, { sessions, minutes: 25 });
      expect(q.milestones[0]!.steps.reduce((s, x) => s + x.times, 0)).toBe(q.milestones[0]!.sessions);
      if (sessions >= 6) expect(q.milestones.reduce((s, m) => s + m.sessions, 0)).toBeLessThanOrEqual(sessions);
    }
  });
});
