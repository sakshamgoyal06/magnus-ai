import type { Db } from "../db/db.js";
import type { MailMessage } from "../google/google.js";
import {
  counts, ESSENTIAL_CATEGORIES, monthSpends, NOT_SPENDING, share, SPEND_COLS, spendRules, type Spend, type SpendCategory,
} from "./spends.js";

/**
 * The numbers and words on top of the spend list: floor (what it costs to exist), usual month, pace,
 * safe to spend this week, recurring payments, the few things worth saying, the activity list and
 * the month letter. All plain code and SQL: no model call, so opening Money costs nothing.
 */

const round = (n: number) => Math.round(n);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
};
const daysIn = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

export const CATEGORY_LABEL: Record<SpendCategory, string> = {
  food: "Eating out", groceries: "Groceries", shopping: "Shopping", travel: "Travel", fuel: "Fuel", bills: "Bills", rent: "Rent",
  health: "Health", entertainment: "Entertainment", education: "Education", home: "Home", personal: "Personal care", gifts: "Gifts",
  investments: "Investments", people: "People", transfers: "Transfers", cash: "Cash", other: "Other",
};

/** Is this spend essential (counts toward the floor)? Your flag, then the category's default. */
export function isEssential(s: Pick<Spend, "essential" | "category">): boolean {
  return s.essential ?? ESSENTIAL_CATEGORIES.includes(s.category);
}

interface MonthStat { month: string; total: number; essential: number; byCategory: Map<string, number>; count: number }

async function monthStat(db: Db, month: string, timeZone: string): Promise<MonthStat> {
  const m = await monthSpends(db, month, timeZone);
  let essential = 0;
  for (const s of m.spends) if (counts(s) && isEssential(s)) essential += share(s);
  return { month, total: m.spent, essential: Math.min(essential, m.spent), byCategory: new Map(m.byCategory.map((c) => [c.category, c.amount])), count: m.spends.length };
}

export interface Baseline {
  floor: number | null;
  usual: number | null;
  /** How many full months the numbers stand on (0–3). Under 3 is shown as "rough". */
  months: number;
  categoryUsual: Record<string, number>;
}

/** Floor and usual from the last three full months that have spends (medians, so one odd month doesn't move them). */
export async function baseline(db: Db, month: string, timeZone: string): Promise<Baseline> {
  const stats: MonthStat[] = [];
  for (let i = 1; i <= 6 && stats.length < 3; i++) {
    const s = await monthStat(db, shiftMonth(month, -i), timeZone);
    if (s.count > 0) stats.push(s);
  }
  if (!stats.length) return { floor: null, usual: null, months: 0, categoryUsual: {} };
  const cats = new Set(stats.flatMap((s) => [...s.byCategory.keys()]));
  const categoryUsual: Record<string, number> = {};
  for (const c of cats) categoryUsual[c] = round(median(stats.map((s) => s.byCategory.get(c) ?? 0)));
  return {
    floor: round(median(stats.map((s) => s.essential))),
    usual: round(median(stats.map((s) => s.total))),
    months: stats.length,
    categoryUsual,
  };
}

export interface Recurring {
  merchant: string; key: string; amount: number; previous: number | null; cadence: "monthly"; next: string; category: SpendCategory;
  essential: boolean; yearly: number; decision: string | null;
}

/** Payments that come back every month at about the same amount (3+ months in the last 6): subscriptions, rent, bills. */
export async function recurring(db: Db, today: string, timeZone: string): Promise<Recurring[]> {
  const rows = await db.query<{ merchant_key: string; merchant: string | null; amount: number; spent_at: string; category: SpendCategory; essential: boolean | null }>(
    `select merchant_key, merchant, amount::float8 as amount, spent_at, category, essential from spends
     where deleted_at is null and status <> 'void' and direction = 'debit' and merchant_key is not null
       and kind = 'purchase' and spent_at > now() - interval '190 days'
     order by spent_at`,
  );
  const rules = await spendRules(db);
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.merchant_key, [...(by.get(r.merchant_key) ?? []), r]);
  const out: Recurring[] = [];
  for (const [key, list] of by) {
    const months = new Map<string, (typeof list)[number]>();
    for (const r of list) {
      const m = new Date(r.spent_at).toLocaleDateString("en-CA", { timeZone }).slice(0, 7);
      // One per month: the biggest (a top-up next to the plan isn't the plan).
      if (!months.has(m) || months.get(m)!.amount < r.amount) months.set(m, r);
    }
    if (months.size < 3) continue;
    const per = [...months.values()];
    const amounts = per.map((r) => r.amount);
    const mid = median(amounts);
    if (amounts.filter((a) => Math.abs(a - mid) <= mid * 0.2).length < 3) continue;
    // Too many in a month is a habit (Swiggy), not a subscription.
    if (list.length > months.size * 2) continue;
    const last = per[per.length - 1];
    const prev = per.length > 1 ? per[per.length - 2].amount : null;
    const next = new Date(new Date(last.spent_at).getTime() + 30 * 86400_000).toLocaleDateString("en-CA", { timeZone });
    out.push({
      merchant: last.merchant ?? key, key, amount: last.amount, previous: prev, cadence: "monthly", next: next < today ? today : next,
      category: last.category, essential: last.essential ?? ESSENTIAL_CATEGORIES.includes(last.category),
      yearly: round(last.amount * 12), decision: rules.get(key)?.subscription ?? null,
    });
  }
  return out.sort((a, b) => a.next.localeCompare(b.next));
}

export interface MoneySummary {
  month: string;
  spent: number;
  floor: number | null;
  usual: number | null;
  months: number;
  day: number;
  days: number;
  /** Where spending "should" be by today at the usual pace, as a fraction of the usual (0–1). */
  paceMark: number | null;
  pace: "under" | "on" | "over" | null;
  safeThisWeek: number | null;
  needsLook: number;
  notes: string[];
  upcoming: { merchant: string; amount: number; on: string }[];
}

/** Everything the Money screen and the Today line need, in one call. */
export async function moneySummary(db: Db, today: string, timeZone: string): Promise<MoneySummary> {
  const month = today.slice(0, 7);
  // Independent reads, sent together (pipelined on one connection).
  const [now, base, [{ n: needsLook }], recur, [leak], [still]] = await Promise.all([
    monthStat(db, month, timeZone),
    baseline(db, month, timeZone),
    db.query<{ n: number }>(
      `select count(*)::int as n from spends where ${NEEDS_LOOK} and spent_at > now() - interval '45 days'`,
    ),
    recurring(db, today, timeZone),
    // Many small spends at one place.
    db.query<{ merchant: string; n: number; total: number }>(
      `select coalesce(max(merchant), merchant_key) as merchant, count(*)::int as n, sum(coalesce(my_share, amount))::float8 as total from spends
       where deleted_at is null and status <> 'void' and direction = 'debit' and merchant_key is not null and kind = 'purchase'
         and to_char(spent_at at time zone $2, 'YYYY-MM') = $1 and amount < 1000
       group by merchant_key having count(*) >= 6 order by count(*) desc limit 1`,
      [month, timeZone],
    ),
    // A subscription they chose to cancel that charged again after they decided.
    db.query<{ merchant: string; amount: number }>(
      `select coalesce(s.merchant, s.merchant_key) as merchant, s.amount::float8 as amount from spends s
       join spend_rules r on r.merchant_key = s.merchant_key and r.subscription = 'cancel'
       where s.deleted_at is null and s.status <> 'void' and s.direction = 'debit' and s.spent_at > r.updated_at + interval '1 day'
       order by s.spent_at desc limit 1`,
    ),
  ]);
  const day = Number(today.slice(8, 10));
  const days = daysIn(month);
  const usual = base.usual;
  const paceMark = usual ? day / days : null;
  const expected = usual ? usual * (day / days) : null;
  const pace = expected == null ? null : now.total > expected * 1.1 ? "over" : now.total < expected * 0.9 ? "under" : "on";
  let safeThisWeek: number | null = null;
  if (usual) {
    const left = Math.max(0, usual - now.total);
    const daysLeft = days - day + 1;
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 Sunday
    const weekLeft = Math.min(daysLeft, dow === 0 ? 1 : 8 - dow);
    safeThisWeek = round((left / daysLeft) * weekLeft);
  }
  const week = addDaysIso(today, 7);
  const upcoming = recur.filter((r) => r.next >= today && r.next <= week && r.decision !== "cancel").map((r) => ({ merchant: r.merchant, amount: r.amount, on: r.next }));

  const notes: string[] = [];
  // Categories running well ahead of their usual month.
  const ahead = [...now.byCategory]
    .map(([c, amt]) => ({ c, amt, usual: base.categoryUsual[c] ?? 0 }))
    .filter((x) => x.amt > 1000 && x.usual > 0 && x.amt > x.usual * 1.25 * Math.max(day / days, 0.5) && !NOT_SPENDING.includes(x.c as SpendCategory))
    .sort((a, b) => (b.amt - b.usual) - (a.amt - a.usual));
  if (ahead[0]) {
    const a = ahead[0];
    const label = CATEGORY_LABEL[a.c as SpendCategory] ?? a.c;
    notes.push(a.amt >= a.usual
      ? `${label} is ₹${fmt(a.amt)} already, more than your usual ₹${fmt(a.usual)} for a whole month.`
      : `${label} is ₹${fmt(a.amt)} on day ${day}, ahead of your usual ₹${fmt(a.usual)} a month.`);
  }
  if (leak) notes.push(`${leak.n} payments at ${leak.merchant} this month, ₹${fmt(leak.total)} in all.`);
  if (upcoming.length) {
    const total = upcoming.reduce((a, u) => a + u.amount, 0);
    notes.push(`${upcoming.length === 1 ? "1 bill" : `${upcoming.length} bills`} due this week: ${upcoming.map((u) => u.merchant).slice(0, 3).join(", ")} · ₹${fmt(total)}`);
  }
  if (still) notes.unshift(`${still.merchant} charged ₹${fmt(still.amount)} again after you chose to cancel it. Worth checking it's really stopped.`);
  const rise = recur.find((r) => r.previous && r.amount > r.previous * 1.05);
  if (rise && notes.length < 3) notes.push(`${rise.merchant} went up from ₹${fmt(rise.previous!)} to ₹${fmt(rise.amount)}.`);
  return {
    month, spent: round(now.total), floor: base.floor, usual, months: base.months, day, days, paceMark, pace, safeThisWeek,
    needsLook, notes: notes.slice(0, 3), upcoming,
  };
}

const fmt = (n: number) => Math.round(n).toLocaleString("en-IN");
function addDaysIso(day: string, n: number) {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10);
}

/** A spend that needs the person: a possible duplicate, or a payment Magnus couldn't place and they haven't explained. */
export const NEEDS_LOOK = `deleted_at is null and reviewed_at is null and status <> 'void' and (status = 'possible_duplicate'
  or (direction = 'debit' and reason is null and kind = 'purchase' and category in ('other', 'people')))`;

export type ActivityFilter = "all" | "review" | "gmail" | "chat";

export interface ActivityRow extends Spend {
  sources: string[];
  senders: string[];
  needs_look: boolean;
}

/** Every spend, newest first, with where it came from: the Activity centre. */
export async function activity(db: Db, opts: { filter?: ActivityFilter; before?: string | null; limit?: number; q?: string | null }): Promise<ActivityRow[]> {
  const where: string[] = ["s.deleted_at is null", "s.status <> 'void'"];
  const params: unknown[] = [];
  if (opts.before) { params.push(opts.before); where.push(`s.spent_at < $${params.length}`); }
  if (opts.filter === "review") where.push(NEEDS_LOOK.replace(/\b(deleted_at|reviewed_at|status|direction|reason|kind|category)\b/g, "s.$1"));
  if (opts.filter === "gmail") where.push(`exists (select 1 from spend_evidence e where e.spend_id = s.id and e.source = 'gmail')`);
  if (opts.filter === "chat") where.push(`exists (select 1 from spend_evidence e where e.spend_id = s.id and e.source in ('chat', 'app'))`);
  if (opts.q) { params.push(`%${opts.q.toLowerCase()}%`); where.push(`(lower(coalesce(s.merchant, '')) like $${params.length} or lower(coalesce(s.reason, '')) like $${params.length} or lower(coalesce(s.notes, '')) like $${params.length})`); }
  params.push(Math.min(opts.limit ?? 50, 200));
  const cols = SPEND_COLS.split(",").map((c) => `s.${c.trim()}`).join(", ");
  const rows = await db.query<ActivityRow & { needs: boolean }>(
    `select ${cols},
       coalesce((select array_agg(distinct e.source) from spend_evidence e where e.spend_id = s.id), array[s.source]) as sources,
       coalesce((select array_agg(distinct e.sender) filter (where e.sender is not null) from spend_evidence e where e.spend_id = s.id), array[]::text[]) as senders,
       (${NEEDS_LOOK.replace(/\b(deleted_at|reviewed_at|status|direction|reason|kind|category)\b/g, "s.$1")}) as needs
     from spends s where ${where.join(" and ")}
     order by s.spent_at desc limit $${params.length}`,
    params,
  );
  return rows.map(({ needs, ...r }) => ({ ...r, sources: (r.sources ?? []).map(String), senders: (r.senders ?? []).map(String), needs_look: !!needs }));
}

/** The words of an alert email that Magnus read, to highlight when the person opens the email. */
export function highlights(mail: Pick<MailMessage, "text">, e: { amount: number; merchant_raw: string | null; account: string | null }): string[] {
  const out: string[] = [];
  const text = mail.text;
  const amt = e.amount.toFixed(2).replace(/\.00$/, "");
  const amountRe = new RegExp(`(?:₹|rs\\.?|inr)\\s*${amt.replace(/\B(?=(\d{3})+(?!\d))/g, ",?").replace(".", "\\.")}(?:\\.\\d{1,2})?`, "i");
  const a = text.match(amountRe);
  if (a) out.push(a[0]);
  if (e.merchant_raw && text.includes(e.merchant_raw)) out.push(e.merchant_raw);
  if (e.account) {
    const acc = text.match(new RegExp(`[xX*]*${e.account}\\b`));
    if (acc) out.push(acc[0]);
  }
  return out;
}

export interface MonthLetter {
  month: string;
  spent: number;
  usual: number | null;
  floor: number | null;
  headline: string;
  story: string;
  findings: string[];
  tryThis: string | null;
  subscriptions: { key: string; merchant: string; amount: number; note: string; decision: string | null }[];
  subscriptionsYearly: number;
}

/** The letter for a finished month: what it came to, what changed, one thing to try, the subscriptions. */
export async function monthLetter(db: Db, month: string, today: string, timeZone: string): Promise<MonthLetter> {
  const stat = await monthStat(db, month, timeZone);
  const base = await baseline(db, month, timeZone);
  const prev = await monthStat(db, shiftMonth(month, -1), timeZone);
  const usual = base.usual;
  const diff = usual ? stat.total - usual : null;
  const changes = [...new Set([...stat.byCategory.keys(), ...Object.keys(base.categoryUsual)])]
    .filter((c) => !NOT_SPENDING.includes(c as SpendCategory))
    .map((c) => ({ c, now: stat.byCategory.get(c) ?? 0, usual: base.categoryUsual[c] ?? prev.byCategory.get(c) ?? 0 }))
    .map((x) => ({ ...x, d: x.now - x.usual }))
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  const up = changes.find((x) => x.d > 500);
  const down = changes.find((x) => x.d < -500);
  const label = (c: string) => CATEGORY_LABEL[c as SpendCategory] ?? c;
  let headline = `₹${fmt(stat.total)} spent.`;
  if (diff != null && Math.abs(diff) >= 500) headline += diff > 0 ? ` ₹${fmt(diff)} over your usual${up && up.d >= diff * 0.6 ? `, mostly ${label(up.c).toLowerCase()}` : ""}.` : ` ₹${fmt(-diff)} under your usual.`;
  else if (usual) headline += " About your usual.";
  const story = [
    base.floor ? `Your floor, what it costs you to exist, is about ₹${fmt(base.floor)}.` : "There isn't enough history yet for your floor; it firms up after three months.",
    stat.essential ? `Essentials this month came to ₹${fmt(stat.essential)}.` : "",
  ].filter(Boolean).join(" ");
  const findings: string[] = [];
  if (up) findings.push(`${label(up.c)} ₹${fmt(up.now)}, up from about ₹${fmt(up.usual)}.`);
  if (down) findings.push(`${label(down.c)} fell to ₹${fmt(down.now)} from about ₹${fmt(down.usual)}.`);
  const [cash] = await db.query<{ out: number; logged: number }>(
    `select coalesce(sum(amount) filter (where kind = 'cash_withdrawal'), 0)::float8 as out,
            coalesce(sum(coalesce(my_share, amount)) filter (where paid_via = 'cash' and kind = 'purchase'), 0)::float8 as logged
     from spends where deleted_at is null and status <> 'void' and direction = 'debit' and to_char(spent_at at time zone $2, 'YYYY-MM') = $1`,
    [month, timeZone],
  );
  if (cash && cash.out - cash.logged >= 500) findings.push(`₹${fmt(cash.out - cash.logged)} cash isn't explained yet.`);
  const [unexplained] = await db.query<{ n: number }>(
    `select count(*)::int as n from spends s where ${NEEDS_LOOK} and to_char(spent_at at time zone $2, 'YYYY-MM') = $1`, [month, timeZone],
  );
  if (findings.length < 3 && unexplained?.n) findings.push(`${unexplained.n} payment${unexplained.n > 1 ? "s" : ""} still need a why.`);
  const tryThis = up ? `Set yourself a soft limit on ${label(up.c).toLowerCase()} for next month, around ₹${fmt(Math.max(up.usual, up.now * 0.8))}. The Money screen shows your pace as the month goes.` : null;
  const subs = (await recurring(db, today, timeZone)).filter((r) => !r.essential || ["entertainment", "education"].includes(r.category));
  return {
    month, spent: round(stat.total), usual, floor: base.floor, headline, story, findings: findings.slice(0, 3), tryThis,
    subscriptions: subs.map((s) => ({
      key: s.key, merchant: s.merchant, amount: s.amount, decision: s.decision,
      note: s.previous && s.amount > s.previous * 1.05 ? `Up from ₹${fmt(s.previous)}` : `₹${fmt(s.yearly)} a year`,
    })),
    subscriptionsYearly: round(subs.reduce((a, s) => a + s.yearly, 0)),
  };
}

/** The person's Keep / Cancel answer for a subscription. */
export async function decideSubscription(db: Db, key: string, decision: "keep" | "cancel" | null) {
  await db.query(
    `insert into spend_rules (merchant_key, subscription) values ($1, $2)
     on conflict (user_id, merchant_key) do update set subscription = excluded.subscription, updated_at = now()`,
    [key, decision],
  );
}

/** A few lines about money for Magnus's chat context: so "can I afford it?" gets a real answer. */
export async function moneyContext(db: Db, today: string, timeZone: string): Promise<string | null> {
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from spends where deleted_at is null`);
  if (!n) return null;
  const [s, recent] = await Promise.all([
    moneySummary(db, today, timeZone),
    db.query<Spend>(
      `select ${SPEND_COLS} from spends where deleted_at is null and status <> 'void' and spent_at > now() - interval '3 days'
       order by spent_at desc limit 10`,
    ),
  ]);
  const lines = [
    `Money this month (${s.month}, day ${s.day} of ${s.days}): spent ₹${fmt(s.spent)}` +
      (s.usual ? `; usual month ₹${fmt(s.usual)}; floor (essentials) ₹${fmt(s.floor ?? 0)}${s.months < 3 ? " (rough, little history)" : ""}; pace ${s.pace}; safe to spend this week ₹${fmt(s.safeThisWeek ?? 0)}` : "; not enough history for a usual month yet") + ".",
  ];
  if (s.upcoming.length) lines.push(`Bills due this week: ${s.upcoming.map((u) => `${u.merchant} ₹${fmt(u.amount)} on ${u.on}`).join(", ")}.`);
  if (recent.length) {
    lines.push("Recent spends (id | date | amount | place | why), for edit_spend:");
    for (const r of recent) {
      lines.push(`${r.id} | ${new Date(r.spent_at).toLocaleDateString("en-CA", { timeZone })} | ₹${fmt(r.amount)}${r.my_share != null ? ` (your share ₹${fmt(r.my_share)})` : ""} | ${r.merchant ?? "?"} | ${r.reason ?? "-"}`);
    }
  }
  return lines.join("\n");
}

export async function recentSpend(db: Db, id: string) {
  const [s] = await db.query<Spend>(`select ${SPEND_COLS} from spends where id = $1 and deleted_at is null`, [id]);
  return s ?? null;
}
