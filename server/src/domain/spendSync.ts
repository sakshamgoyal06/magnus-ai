import type { SyncProgress, SyncResult } from "./spends.js";

/**
 * "Check Gmail" as a job on the server: the app starts it and can leave, and the job keeps going.
 * One per person at a time (a second tap joins the running one). Finished jobs are kept an hour so
 * the app can pick up the result when it comes back. In memory: one server instance.
 */
export interface SyncJob {
  id: string;
  state: "running" | "done" | "failed";
  phase: SyncProgress["phase"];
  total: number;
  done: number;
  startedAt: string;
  finishedAt: string | null;
  result: SyncResult | null;
  error: string | null;
}

const KEEP_MS = 60 * 60 * 1000;

export class SyncJobs {
  private jobs = new Map<string, { job: SyncJob; promise: Promise<SyncJob> }>();

  get(userId: string): SyncJob | null {
    const j = this.jobs.get(userId);
    if (j && j.job.state !== "running" && Date.now() - Date.parse(j.job.finishedAt ?? j.job.startedAt) > KEEP_MS) {
      this.jobs.delete(userId);
      return null;
    }
    return j ? { ...j.job } : null;
  }

  /** Start a check for this person, or join the one already running. */
  start(userId: string, run: (progress: (p: SyncProgress) => void) => Promise<SyncResult>): { job: SyncJob; promise: Promise<SyncJob> } {
    const running = this.jobs.get(userId);
    if (running?.job.state === "running") return { job: { ...running.job }, promise: running.promise };
    const job: SyncJob = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, state: "running", phase: "searching",
      total: 0, done: 0, startedAt: new Date().toISOString(), finishedAt: null, result: null, error: null,
    };
    const promise = run((p) => { job.phase = p.phase; job.total = p.total; job.done = p.done; })
      .then((r) => { job.state = "done"; job.result = r; return job; })
      .catch((e: unknown) => { job.state = "failed"; job.error = e instanceof Error ? e.message : String(e); return job; })
      .finally(() => { job.finishedAt = new Date().toISOString(); })
      .then(() => ({ ...job }));
    this.jobs.set(userId, { job, promise });
    return { job: { ...job }, promise };
  }
}
