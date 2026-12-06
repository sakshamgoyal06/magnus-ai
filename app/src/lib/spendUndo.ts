import { spendsApi, type LogResult } from "./spends";

/** Undo a spend you just logged: remove it, or, if it was matched to a bank email, take your note back off. */
export async function undoLog(r: LogResult) {
  if (r.outcome !== "merged") { await spendsApi.remove(r.spend.id); return; }
  const d = await spendsApi.detail(r.spend.id);
  const mine = [...d.evidence].reverse().find((e) => e.source === "app");
  if (!mine) return;
  const own = await spendsApi.detach(mine.id);
  await spendsApi.remove(own.id);
}
