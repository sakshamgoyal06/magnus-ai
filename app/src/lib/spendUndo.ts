import { askGoogle, cachedGoogle, googleStatus } from "./google";
import { spendsApi, type LogResult, type SyncResult } from "./spends";

/** Undo a spend you just logged: remove it, or, if it was matched to a bank email, take your note back off. */
export async function undoLog(r: LogResult) {
  if (r.outcome !== "merged") { await spendsApi.remove(r.spend.id); return; }
  const d = await spendsApi.detail(r.spend.id);
  const mine = [...d.evidence].reverse().find((e) => e.source === "app");
  if (!mine) return;
  const own = await spendsApi.detach(mine.id);
  await spendsApi.remove(own.id);
}

/**
 * Check Gmail for new bank emails. If Gmail isn't allowed yet (signing in with Google only gives your name
 * and email), explain and open Google's permission screen right away instead of failing. Null if they said not now.
 */
export async function checkGmail(): Promise<SyncResult | null> {
  const status = await googleStatus().catch(() => cachedGoogle());
  if (status && !status.features.gmail && !(await askGoogle("gmail"))) return null;
  try {
    return await spendsApi.sync();
  } catch (e) {
    if (!(e instanceof Error) || !/allow gmail|isn't connected/i.test(e.message)) throw e;
    await googleStatus().catch(() => null);
    if (!(await askGoogle("gmail"))) return null;
    return spendsApi.sync();
  }
}
