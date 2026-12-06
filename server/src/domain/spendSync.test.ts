import { describe, expect, it } from "vitest";
import { SyncJobs } from "./spendSync.js";

describe("Check Gmail jobs", () => {
  it("runs once per person, reports progress, and keeps the result to pick up later", async () => {
    const jobs = new SyncJobs();
    let finish!: () => void;
    const gate = new Promise<void>((r) => { finish = r; });
    let runs = 0;
    const run = async (progress: (p: { phase: "reading"; total: number; done: number }) => void) => {
      runs++;
      progress({ phase: "reading", total: 120, done: 40 });
      await gate;
      return { checked: 120, added: 5, byAi: 0, skipped: 0, duplicates: 0, merged: 1, refunds: 0 };
    };
    const a = jobs.start("u1", run);
    const b = jobs.start("u1", run);
    expect(runs).toBe(1);
    expect(b.job.id).toBe(a.job.id);
    expect(jobs.get("u1")).toMatchObject({ state: "running", done: 40, total: 120 });
    expect(jobs.get("u2")).toBeNull();
    finish();
    expect(await a.promise).toMatchObject({ state: "done", result: { added: 5 } });
    expect(jobs.get("u1")).toMatchObject({ state: "done", result: { merged: 1 } });
  });

  it("says why it failed", async () => {
    const jobs = new SyncJobs();
    const { promise } = jobs.start("u1", async () => { throw new Error("Gmail said no"); });
    expect(await promise).toMatchObject({ state: "failed", error: "Gmail said no" });
  });
});
