import { askGoogle, cachedGoogle, googleStatus } from "./google";
import { emit } from "./bus";
import { spendsApi, type LogResult, type SyncJob, type SyncResult } from "./spends";

/** Undo a spend you just logged: remove it, or, if it was matched to a bank email, take your note back off. */
export async function undoLog(r: LogResult) {
  if (r.outcome !== "merged") { await spendsApi.remove(r.spend.id); return; }
  const d = await spendsApi.detail(r.spend.id);
  const mine = [...d.evidence].reverse().find((e) => e.source === "app");
  if (!mine) return;
  const own = await spendsApi.detach(mine.id);
  await spendsApi.remove(own.id);
}

/** "Read 40 of 120 emails" for a running check. */
export function syncLabel(j: SyncJob): string {
  if (j.phase === "searching" || !j.total) return "Looking for bank emails…";
  if (j.phase === "reading") return `Read ${j.done} of ${j.total} emails…`;
  return `Sorting ${j.done} of ${j.total}…`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Follow a check running on the server until it ends. Missed polls (app in the background, a blip) just try again. */
export async function followSync(onProgress: (j: SyncJob) => void, first?: SyncJob | null): Promise<SyncResult> {
  let job = first ?? null;
  let misses = 0;
  for (;;) {
    if (job) {
      onProgress(job);
      if (job.state === "done" && job.result) { emit("spends"); return job.result; }
      if (job.state === "failed") throw new Error(job.error ?? "Couldn't check Gmail");
    }
    await sleep(1500);
    try { job = (await spendsApi.syncStatus()).job; misses = 0; }
    catch (e) { if (++misses > 20) throw e; }
    if (!job) throw new Error("The check stopped. Try again.");
  }
}

/** A check already running (started earlier, or by another screen), to pick up on return. */
export async function runningSync(): Promise<SyncJob | null> {
  const { job } = await spendsApi.syncStatus().catch(() => ({ job: null }));
  return job?.state === "running" ? job : null;
}

/**
 * Check Gmail for new bank emails. It runs on the server, so leaving the app doesn't stop it.
 * If Gmail isn't allowed yet (signing in with Google only gives your name and email), explain and
 * open Google's permission screen right away instead of failing. Null if they said not now.
 */
export async function checkGmail(onProgress: (j: SyncJob) => void = () => {}): Promise<SyncResult | null> {
  const status = await googleStatus().catch(() => cachedGoogle());
  if (status && !status.features.gmail && !(await askGoogle("gmail"))) return null;
  let started: SyncJob;
  try {
    started = (await spendsApi.startSync()).job;
  } catch (e) {
    if (!(e instanceof Error) || !/allow gmail|isn't connected/i.test(e.message)) throw e;
    await googleStatus().catch(() => null);
    if (!(await askGoogle("gmail"))) return null;
    started = (await spendsApi.startSync()).job;
  }
  return followSync(onProgress, started);
}
