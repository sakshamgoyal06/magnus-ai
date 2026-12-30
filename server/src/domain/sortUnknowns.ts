import type { Db } from "../db/db.js";
import type { Google } from "../google/google.js";
import { recordUsage } from "./usage.js";
import {
  editSpend, fileUnreadEmail, getSpend, merchantKey, setSpendDeleted, SPEND_COLS, type RuleUndo, type Spend, type SpendCategory, type SpendReader,
} from "./spends.js";

/**
 * Sort unknowns: spends that count but have no category yet, grouped by payee (most frequent first) so
 * one answer files them all, or one by one. "Let Claude sort these" reads each one's bank email and
 * files the sure answers; unsure ones keep Claude's pick for the person to confirm. Bank emails the
 * code couldn't read at all are read by Claude first, on the same tap. Nothing here runs by itself.
 */

export interface UnknownGroup {
  key: string | null; merchant: string | null; count: number; amount: number; spends: Spend[];
  /** Claude's pick from an earlier "Let Claude sort these" that wasn't sure enough to file. */
  suggestion: { category: SpendCategory; kind: string; reason: string } | null;
}

const UNKNOWN = `deleted_at is null and status <> 'void' and direction = 'debit' and category = 'other'
  and kind not in ('transfer', 'wallet_load')
  and coalesce(suggestion->>'kind', '') <> 'said_other'
  and (merchant_key is null or merchant_key not in (select r.merchant_key from spend_rules r where r.category = 'other'))`;

/** The spends still waiting for a category. "Other" picked by the person (or set for the payee) is an answer, not an unknown. */
export async function unknownIds(db: Db): Promise<Set<string>> {
  return new Set((await db.query<{ id: string }>(`select id from spends where ${UNKNOWN}`)).map((s) => s.id));
}

export async function unknownSpends(db: Db): Promise<{ groups: UnknownGroup[]; unread: number; total: number }> {
  const spends = await db.query<Spend & { merchant_key: string | null; suggestion: UnknownGroup["suggestion"] }>(
    `select ${SPEND_COLS}, merchant_key, suggestion from spends where ${UNKNOWN} order by spent_at desc limit 500`,
  );
  const by = new Map<string, UnknownGroup>();
  for (const s of spends) {
    const k = s.merchant_key ?? `one:${s.id}`;
    const g = by.get(k) ?? { key: s.merchant_key, merchant: s.merchant, count: 0, amount: 0, spends: [], suggestion: null };
    g.count++; g.amount += s.my_share ?? s.amount; g.spends.push(s);
    g.suggestion ??= s.suggestion ?? null;
    by.set(k, g);
  }
  const groups = [...by.values()].map((g) => ({ ...g, amount: Math.round(g.amount) }))
    .sort((a, b) => b.count - a.count || b.amount - a.amount);
  const [u] = await db.query<{ n: number }>(`select count(*)::int as n from spend_unread`);
  return { groups, unread: u?.n ?? 0, total: spends.length };
}

/** What a sorting answer can be: a category, or "not spending" (own account / card bill), or "not real". */
export type SortAnswer = { category: SpendCategory } | { notSpending: true } | { remove: true };

/**
 * File several spends with one answer. With `always`, the payee's rule is set once (so future spends
 * there file themselves) and the rest of the group follows. Returns what Undo needs.
 */
export async function sortSpends(db: Db, ids: string[], a: SortAnswer & { essential?: boolean | null; reason?: string | null; always?: boolean }) {
  const before: { id: string; category: SpendCategory; deleted: boolean }[] = [];
  let ruleUndo: RuleUndo | undefined;
  for (const [i, id] of ids.entries()) {
    const s = await getSpend(db, id);
    if (!s) continue;
    before.push({ id, category: s.category, deleted: !!s.deleted_at });
    if ("remove" in a) { await setSpendDeleted(db, id, true); continue; }
    const category: SpendCategory = "notSpending" in a ? "transfers" : a.category;
    const r = await editSpend(db, id, {
      category, ...(a.essential != null ? { essential: a.essential } : {}), ...(a.reason ? { reason: a.reason } : {}),
      justThis: !(a.always ?? true) || i > 0, reviewed: true,
      saidOther: category === "other",
    });
    if (i === 0) ruleUndo = r?.ruleUndo;
  }
  return { sorted: before.length, before, ruleUndo };
}

export interface Classified {
  kind: "purchase" | "person" | "own_account" | "card_bill" | "refund" | "not_a_transaction";
  payee: string | null; category: SpendCategory; confidence: number; reason: string;
}
export interface SpendClassifier {
  classify(x: { subject: string; text: string; amount: number; payee: string | null; owner: string | null }): Promise<Classified | null>;
}

/** Filed straight away at or above this; below it, the pick waits for the person. */
export const SURE = 0.85;

export interface ClaudeSortResult { read: number; added: number; filed: number; suggested: number; removed: number; failed: number }

/**
 * "Let Claude sort these": first the bank emails the code couldn't read (each read once, then off the
 * list), then every unknown spend's email. Sure answers are filed (with the payee's rule, so the next
 * one files itself); unsure ones are kept as a suggestion. At most `max` emails a tap.
 */
export async function claudeSort(db: Db, google: Google, ai: SpendReader & SpendClassifier, opts: { max?: number; today: string } ): Promise<ClaudeSortResult> {
  const res: ClaudeSortResult = { read: 0, added: 0, filed: 0, suggested: 0, removed: 0, failed: 0 };
  let left = opts.max ?? 60;
  const usage = () => recordUsage(db, "spend_sort", "claude-haiku", { input: 0, output: 0 }, opts.today).catch(() => {});

  for (const u of await db.query<{ gmail_id: string }>(`select gmail_id from spend_unread order by at desc limit $1`, [Math.min(20, left)])) {
    left--; res.read++;
    const r = await fileUnreadEmail(db, google, ai, u.gmail_id).catch(() => null);
    await usage();
    if (r === "added") res.added++;
    else if (r == null) res.failed++;
  }

  const [me] = await db.query<{ name: string | null }>(`select name from users where id = lifeos_uid()`).catch(() => []);
  const rows = await db.query<{ id: string; amount: number; merchant: string | null; gmail_id: string | null; original_text: string | null }>(
    `select s.id, s.amount::float8 as amount, s.merchant, coalesce(s.gmail_id, (select e.gmail_id from spend_evidence e
       where e.spend_id = s.id and e.gmail_id is not null limit 1)) as gmail_id, s.original_text
     from spends s where ${UNKNOWN} and s.suggestion is null order by s.spent_at desc limit $1`,
    [Math.max(0, left)],
  );
  // A payee answered once covers its other spends: ask Claude once per payee.
  const seen = new Map<string, Classified | null>();
  for (const s of rows) {
    const key = merchantKey(s.merchant);
    let c: Classified | null | undefined = key ? seen.get(key) : undefined;
    if (c === undefined) {
      let subject = "", text = s.original_text ?? "";
      if (s.gmail_id) {
        try { const m = await google.readMail(s.gmail_id); subject = m.subject; text = m.text; } catch { /* use the stored lines */ }
      }
      c = await ai.classify({ subject, text, amount: s.amount, payee: s.merchant, owner: me?.name ?? null }).catch(() => null);
      await usage();
      if (key) seen.set(key, c);
    }
    if (!c) { res.failed++; continue; }
    const cur = await getSpend(db, s.id);
    if (!cur || cur.deleted_at) continue;
    if (cur.category !== "other") { res.filed++; continue; } // filed by the payee's rule a moment ago
    // "Other" from Claude is no answer: it stays on the list for the person.
    const unsure = c.category === "other" && (c.kind === "purchase" || c.kind === "person" || c.kind === "refund");
    if (c.confidence >= SURE && !unsure) {
      if (c.kind === "not_a_transaction") { await setSpendDeleted(db, s.id, true); res.removed++; continue; }
      const category: SpendCategory = c.kind === "own_account" || c.kind === "card_bill" ? "transfers" : c.category;
      await editSpend(db, s.id, { category, ...(cur.merchant ? {} : c.payee ? { merchant: c.payee } : {}) });
      await db.query(`update spends set reason = coalesce(reason, $2), reason_by = case when reason is null then 'magnus' else reason_by end where id = $1`,
        [s.id, c.reason.slice(0, 300)]);
      res.filed++;
    } else {
      await db.query(`update spends set suggestion = $2::jsonb where id = $1`,
        [s.id, { category: c.kind === "own_account" || c.kind === "card_bill" ? "transfers" : c.category, kind: c.kind, reason: c.reason }]);
      res.suggested++;
    }
  }
  return res;
}
