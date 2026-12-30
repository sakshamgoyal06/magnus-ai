import type { Db } from "../db/db.js";
import { baseline } from "./money.js";
import { spendHistory, unusualReason } from "./moneyAlerts.js";
import { unknownIds } from "./sortUnknowns.js";
import { counts, merchantKey, monthSpends, NOT_SPENDING, share, type Spend, type SpendCategory } from "./spends.js";

/**
 * What a month's Money screen shows beyond the list: the usual to compare with, per category too,
 * the biggest spends and payees, what stands out, what is still unknown, and what only moved.
 * All by code from the stored spends.
 */
export interface MonthInsights {
  usual: number | null;
  /** Usual monthly total per category (medians of recent months). */
  categoryUsual: Record<string, number>;
  /** Biggest single spends that count, newest first among equals. */
  top: { id: string; merchant: string | null; amount: number; category: SpendCategory; spent_at: string }[];
  /** Who got the most this month, grouped by payee. */
  payees: { merchant: string; count: number; amount: number; category: SpendCategory }[];
  /** Spends that stand out and the person hasn't explained yet, by id: "big", or "8× your usual eating out". */
  flags: Record<string, string>;
  /** Spends that count but have no category yet. */
  unknown: { count: number; amount: number };
  /** Bank emails the code couldn't read, waiting for "Let Claude read these". */
  unread: number;
  possibleDuplicates: number;
  /** Money that left but isn't spending: transfers, card bills, investments. */
  moved: number;
}

/** The person has been here (a why, a category, their own log), so it isn't news any more. Claude's own sorting doesn't count. */
const explained = (s: Pick<Spend, "reviewed_at" | "reason_by">) => !!s.reviewed_at && s.reason_by !== "magnus";

export async function monthInsights(db: Db, month: string, timeZone: string): Promise<MonthInsights> {
  const m = await monthSpends(db, month, timeZone);
  const b = await baseline(db, month, timeZone);
  const counted = m.spends.filter((s) => counts(s));
  const top = [...counted].sort((a, b) => share(b) - share(a) || b.spent_at.localeCompare(a.spent_at)).slice(0, 5)
    .map((s) => ({ id: s.id, merchant: s.merchant, amount: share(s), category: s.category, spent_at: s.spent_at }));
  const by = new Map<string, { merchant: string; count: number; amount: number; category: SpendCategory }>();
  for (const s of counted) {
    const key = merchantKey(s.merchant);
    if (!key) continue;
    const p = by.get(key) ?? { merchant: s.merchant!, count: 0, amount: 0, category: s.category };
    p.count++; p.amount += share(s);
    by.set(key, p);
  }
  const payees = [...by.values()].sort((a, b) => b.amount - a.amount).slice(0, 5).map((p) => ({ ...p, amount: Math.round(p.amount) }));
  const first = `${month}-01T00:00:00Z`;
  const h = await spendHistory(db, first);
  const flags: Record<string, string> = {};
  for (const s of counted) { const why = explained(s) ? null : unusualReason(s, h); if (why) flags[s.id] = why; }
  const waiting = await unknownIds(db);
  const unknown = counted.filter((s) => waiting.has(s.id));
  const [u] = await db.query<{ n: number }>(`select count(*)::int as n from spend_unread`).catch(() => [{ n: 0 }]);
  return {
    usual: b.usual,
    categoryUsual: b.categoryUsual,
    top,
    payees,
    flags,
    unknown: { count: unknown.length, amount: Math.round(unknown.reduce((a, s) => a + share(s), 0)) },
    unread: u?.n ?? 0,
    possibleDuplicates: m.spends.filter((s) => s.status === "possible_duplicate").length,
    moved: Math.round(m.spends.filter((s) => s.direction === "debit" && !s.deleted_at && s.status !== "void"
      && (NOT_SPENDING.includes(s.category) || ["transfer", "wallet_load"].includes(s.kind))).reduce((a, s) => a + s.amount, 0)),
  };
}
