import type { Db } from "../db/db.js";

/**
 * What each person's Claude calls cost, and the daily limits that keep one account (or a bug)
 * from running up the bill. Limits are per user over the last 24 hours. One global daily budget
 * stops every AI call if crossed.
 */

export const LIMITS = { captures: 150, journal: 30, aiReads: 20, drafts: 10, placeSearches: 80, routes: 40 } as const;
export type LimitKind = keyof typeof LIMITS;

// USD per million tokens (input, output). Estimates for limits and the admin page, not billing.
const PRICES: [RegExp, number, number][] = [
  [/haiku-5/, 0.1, 0.5], [/haiku/, 1, 5], [/sonnet-5/, 2, 10], [/sonnet/, 3, 15], [/opus-5-5/, 4, 20], [/opus/, 5, 25],
];

export function costUsd(model: string | null | undefined, input: number, output: number): number {
  const p = PRICES.find(([re]) => re.test(model ?? ""));
  if (!p) return 0;
  return (input * p[1] + output * p[2]) / 1_000_000;
}

export class LimitError extends Error {
  constructor(message: string, public limit: string) { super(message); }
}

/** Record one Claude call for the current user (db answers as that user). */
export async function recordUsage(
  db: Db, kind: string, model: string | null | undefined, usage: { input?: number; output?: number } | null | undefined, day: string,
) {
  const input = usage?.input ?? 0, output = usage?.output ?? 0;
  if (!model && !input && !output) return;
  await db.query(
    `insert into ai_usage (day, kind, model, input_tokens, output_tokens, cost_usd) values ($1, $2, $3, $4, $5, $6)`,
    [day, kind, model ?? null, input, output, costUsd(model, input, output)],
  );
}

/** The current user's counts over the last 24 hours. */
export async function usageToday(db: Db): Promise<Record<LimitKind, number> & { costUsd: number }> {
  const [r] = await db.query<{ captures: number; journal: number; ai_reads: number; drafts: number; place_searches: number; routes: number; cost: number }>(
    `select
       (select count(*)::int from captures where created_at > now() - interval '24 hours') as captures,
       (select count(*)::int from journal_entries where created_at > now() - interval '24 hours') as journal,
       (select count(*)::int from ai_usage where kind = 'spend_read' and created_at > now() - interval '24 hours') as ai_reads,
       (select count(*)::int from ai_usage where kind = 'draft' and created_at > now() - interval '24 hours') as drafts,
       (select count(*)::int from ai_usage where kind = 'place_search' and created_at > now() - interval '24 hours') as place_searches,
       (select count(*)::int from ai_usage where kind = 'route' and created_at > now() - interval '24 hours') as routes,
       (select coalesce(sum(cost_usd), 0)::float8 from ai_usage where created_at > now() - interval '24 hours') as cost`,
  );
  return { captures: r.captures, journal: r.journal, aiReads: r.ai_reads, drafts: r.drafts, placeSearches: r.place_searches, routes: r.routes, costUsd: r.cost };
}

/** Everyone's AI spend over the last 24 hours (server connection). */
export async function globalSpend(root: Db): Promise<number> {
  const [r] = await root.query<{ cost: number }>(
    `select coalesce(sum(cost_usd), 0)::float8 as cost from ai_usage where created_at > now() - interval '24 hours'`,
  );
  return r.cost;
}

/** Throw a LimitError (HTTP 429) if this user is at their limit, or LifeOS is at its daily budget. */
export async function checkLimit(db: Db, kind: LimitKind, budgetUsd: number | null, spentToday: () => Promise<number>) {
  if (budgetUsd != null && (await spentToday()) >= budgetUsd) {
    throw new LimitError("LifeOS has paused AI for today. Your note is saved on your phone and will go through tomorrow.", "global");
  }
  const u = await usageToday(db);
  if (u[kind] >= LIMITS[kind]) {
    const what = { captures: "captures", journal: "journal entries", aiReads: "email reads", drafts: "drafts", placeSearches: "map searches", routes: "routes" }[kind];
    throw new LimitError(`You've reached today's limit of ${LIMITS[kind]} ${what}. It resets within 24 hours, and anything on your phone waits till then.`, kind);
  }
}
