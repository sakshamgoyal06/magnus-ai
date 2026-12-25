/**
 * Things the phone shows once (goal checks, money alerts). The app can ask twice in the same second
 * when it opens, before the first answer is marked seen, and then notifies twice. So what one
 * request was given is held back from the next ones for a short while. Not marked seen by then
 * (the answer never arrived), it is offered again.
 *
 * Kept in memory: the server is one process, and a restart only means the thing may be offered again.
 */
export const HAND_OUT_MS = 2 * 60_000;

export function handOut(clock: () => number = Date.now, holdMs = HAND_OUT_MS) {
  const until = new Map<string, number>();
  return function fresh<T extends { id: string }>(rows: T[]): T[] {
    const now = clock();
    for (const [id, t] of until) if (t <= now) until.delete(id);
    const out = rows.filter((r) => !until.has(r.id));
    for (const r of out) until.set(r.id, now + holdMs);
    return out;
  };
}
