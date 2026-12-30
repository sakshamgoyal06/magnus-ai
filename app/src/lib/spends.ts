import type { IconName } from "./icons/glyphs";
import { request } from "./api";
import { emit } from "./bus";
export { monthLabel, rupees, shiftMonth } from "./money";

/** Money: spends told to Magnus in chat, added with +, and read from bank alert emails in Gmail. */
export const SPEND_CATEGORIES = [
  "food", "groceries", "shopping", "travel", "fuel", "bills", "rent", "home", "health", "personal", "entertainment",
  "education", "gifts", "people", "investments", "transfers", "cash", "other",
] as const;
export type SpendCategory = (typeof SPEND_CATEGORIES)[number];

export const CATEGORY_META: Record<SpendCategory, { label: string; icon: IconName }> = {
  food: { label: "Eating out", icon: "pizza" }, groceries: { label: "Groceries", icon: "basket" },
  shopping: { label: "Shopping", icon: "shopping-bag" }, travel: { label: "Travel", icon: "taxi" },
  fuel: { label: "Fuel", icon: "gas-pump" }, bills: { label: "Bills", icon: "lightning" }, rent: { label: "Rent", icon: "key" },
  home: { label: "Home", icon: "wrench" }, health: { label: "Health", icon: "first-aid" }, personal: { label: "Personal care", icon: "scissors" },
  entertainment: { label: "Fun", icon: "popcorn" }, education: { label: "Learning", icon: "graduation-cap" }, gifts: { label: "Gifts", icon: "gift" },
  people: { label: "People", icon: "users" }, investments: { label: "Investments", icon: "trend-up" },
  transfers: { label: "Transfers", icon: "arrows-left-right" }, cash: { label: "Cash", icon: "money" }, other: { label: "Other", icon: "tag" },
};
/** Not counted as spending: moving money between your own accounts, paying the card bill, investing. */
export const NOT_SPENDING: SpendCategory[] = ["transfers", "investments"];
export const ESSENTIAL: SpendCategory[] = ["groceries", "bills", "rent", "health", "fuel", "home", "education"];
export const PAID_VIA = ["upi", "card", "cash", "netbanking", "wallet"] as const;
export type PaidVia = (typeof PAID_VIA)[number];
export const PAID_LABEL: Record<PaidVia, string> = { upi: "UPI", card: "Card", cash: "Cash", netbanking: "Net banking", wallet: "Wallet" };

export interface Spend {
  id: string; source: "gmail" | "manual" | "chat" | "app"; direction: "debit" | "credit"; amount: number; currency: string;
  merchant: string | null; category: SpendCategory; account: string | null; bank: string | null; spent_at: string;
  original_text: string | null; parsed_by: string; edited_at: string | null; deleted_at: string | null;
  reason: string | null; reason_by: string | null; notes: string | null; my_share: number | null; split_with: string | null;
  settled_at: string | null; kind: string; essential: boolean | null; paid_via: PaidVia | null; time_precision: string;
  status: "confirmed" | "possible_duplicate" | "void"; duplicate_of: string | null; refund_of: string | null;
  reviewed_at: string | null; capture_id: string | null;
}
export interface ActivityRow extends Spend { sources: string[]; senders: string[]; needs_look: boolean }
export interface Evidence {
  id: string; source: "chat" | "app" | "gmail" | "manual"; gmail_id: string | null; sender: string | null; at: string; amount: number;
  direction: string; account: string | null; merchant_raw: string | null; excerpt: string | null; parsed_by: string | null; match: string;
}
export interface SpendDetail { spend: Spend; evidence: Evidence[]; duplicateOf: Spend | null; refundOf: Spend | null; refunds: Spend[] }
export interface SpendMonth {
  month: string; spent: number; received: number; byCategory: { category: SpendCategory; amount: number }[];
  spends: Spend[]; trend: { month: string; spent: number }[]; lastSync: string | null;
  gmail?: GmailState; insights?: MonthInsights;
}
export interface UnknownGroup {
  key: string | null; merchant: string | null; count: number; amount: number; spends: Spend[];
  suggestion: { category: SpendCategory; kind: string; reason: string } | null;
}
export interface UnknownList { groups: UnknownGroup[]; unread: number; total: number }
/** Is Gmail feeding Money: "reconnect" when Google ended the sign-in. */
export interface GmailState { state: "ok" | "reconnect" | "off"; readAt: string | null }
export interface MonthInsights {
  usual: number | null; categoryUsual: Record<string, number>;
  top: { id: string; merchant: string | null; amount: number; category: SpendCategory; spent_at: string }[];
  payees: { merchant: string; count: number; amount: number; category: SpendCategory }[];
  /** Spend id → why it stands out ("big", "8× your usual eating out"). */
  flags: Record<string, string>;
  unknown: { count: number; amount: number }; unread: number; possibleDuplicates: number; moved: number;
}
export type GmailMode = "auto" | "tap";
export interface MoneySummary {
  month: string; spent: number; floor: number | null; usual: number | null; months: number; day: number; days: number;
  /** How far through the month (0–1): usual × paceMark is where spending usually is by today. */
  paceMark: number | null; pace: "under" | "on" | "over" | null; safeThisWeek: number | null; needsLook: number;
  notes: string[]; upcoming: { merchant: string; amount: number; on: string }[]; lastSync: string | null; gmailMode: GmailMode;
}
export interface MonthLetter {
  month: string; spent: number; usual: number | null; floor: number | null; headline: string; story: string; findings: string[];
  tryThis: string | null; subscriptions: { key: string; merchant: string; amount: number; note: string; decision: string | null }[];
  subscriptionsYearly: number;
}
export interface SpendEmail { id: string; from: string; subject: string; at: string; text: string; highlights: string[]; gmailLink: string }
export interface SyncResult { checked: number; added: number; merged?: number; refunds?: number; byAi: number; skipped: number; duplicates: number }
export interface LogResult { outcome: "added" | "merged" | "possible_duplicate"; spend: Spend; duplicateOf?: Spend | null }
export interface SyncJob {
  id: string; state: "running" | "done" | "failed"; phase: "searching" | "reading" | "filing"; total: number; done: number;
  startedAt: string; finishedAt: string | null; result: SyncResult | null; error: string | null;
}
export type ActivityFilter = "all" | "review" | "gmail" | "chat";
export interface SpendPatch {
  amount?: number; merchant?: string | null; category?: SpendCategory; direction?: "debit" | "credit"; reason?: string | null;
  notes?: string | null; essential?: boolean | null; my_share?: number | null; split_with?: string | null; paid_via?: PaidVia | null;
  spentOn?: string; reviewed?: boolean; settled?: boolean; justThis?: boolean; restoreRule?: RuleUndo;
  /** Other, picked by the person: it counts as sorted. */
  saidOther?: boolean;
}
/** What "Always for <merchant>" changed, so "Just this one" or Undo can put it back. */
export interface RuleUndo { hadRule: boolean; prev: SpendCategory | null; to: SpendCategory; moved: { id: string; category: SpendCategory }[] }

const changed = <T,>(p: Promise<T>) => p.then((r) => { emit("spends"); return r; });

export const spendsApi = {
  month: (month: string) => request<SpendMonth>(`/v1/spends?month=${month}`),
  summary: () => request<MoneySummary>("/v1/spends/summary"),
  activity: (filter: ActivityFilter, opts: { before?: string; q?: string } = {}) => {
    const qs = new URLSearchParams({ filter });
    if (opts.before) qs.set("before", opts.before);
    if (opts.q) qs.set("q", opts.q);
    return request<{ spends: ActivityRow[]; lastSync: string | null; gmailMode: GmailMode }>(`/v1/spends/activity?${qs.toString()}`);
  },
  detail: (id: string) => request<SpendDetail>(`/v1/spends/${id}`),
  email: (evidenceId: string) => request<SpendEmail>(`/v1/spends/evidence/${evidenceId}/email`),
  letter: (month?: string) => request<MonthLetter>(`/v1/spends/letter${month ? `?month=${month}` : ""}`),
  settings: () => request<{ gmailMode: GmailMode }>("/v1/spends/settings"),
  setGmailMode: (gmailMode: GmailMode) => changed(request<{ gmailMode: GmailMode }>("/v1/spends/settings", { method: "PUT", json: { gmailMode } })),
  forgetEmail: () => changed(request<{ ok: true }>("/v1/spends/forget-email", { method: "POST", json: {} })),
  decide: (key: string, decision: "keep" | "cancel" | null) =>
    changed(request<{ ok: true }>("/v1/spends/subscriptions", { method: "POST", json: { key, decision } })),
  /** Start Check Gmail on the server; it keeps going if you leave the app. */
  startSync: () => request<{ job: SyncJob }>("/v1/spends/sync", { method: "POST", json: { background: true } }),
  syncStatus: () => request<{ job: SyncJob | null; lastSync: string | null }>("/v1/spends/sync"),
  sync: () => changed(request<SyncResult>("/v1/spends/sync", { method: "POST", json: {}, timeoutMs: 120_000 })),
  log: (b: {
    amount: number; merchant?: string | null; reason?: string | null; notes?: string | null; category?: SpendCategory | null;
    spentOn?: string | null; paidVia?: PaidVia | null; myShare?: number | null; splitWith?: string | null; essential?: boolean | null;
  }) => changed(request<LogResult>("/v1/spends", { method: "POST", json: b })),
  unknown: () => request<UnknownList>("/v1/spends/unknown"),
  sort: (b: { ids: string[]; category?: SpendCategory; notSpending?: true; remove?: true; essential?: boolean | null; reason?: string | null; always?: boolean }) =>
    changed(request<{ sorted: number; before: { id: string; category: SpendCategory; deleted: boolean }[]; ruleUndo?: RuleUndo }>("/v1/spends/sort", { method: "POST", json: b })),
  claudeSort: () => changed(request<{ read: number; added: number; filed: number; suggested: number; removed: number; failed: number }>(
    "/v1/spends/claude-sort", { method: "POST", json: {}, timeoutMs: 180_000 })),
  edit: (id: string, b: SpendPatch) => changed(request<{ spend: Spend; alsoMoved: number; ruleUndo?: RuleUndo }>(`/v1/spends/${id}`, { method: "PATCH", json: b })),
  remove: (id: string) => changed(request<Spend>(`/v1/spends/${id}`, { method: "DELETE" })),
  restore: (id: string) => changed(request<Spend>(`/v1/spends/${id}/restore`, { method: "POST", json: {} })),
  merge: (id: string, into: string) => changed(request<Spend>(`/v1/spends/${id}/merge`, { method: "POST", json: { into } })),
  separate: (id: string) => changed(request<Spend>(`/v1/spends/${id}/separate`, { method: "POST", json: {} })),
  detach: (evidenceId: string) => changed(request<Spend>(`/v1/spends/evidence/${evidenceId}/detach`, { method: "POST", json: {} })),
};

/** What counts toward this month: my share of a split, nothing for void, transfers or money in. */
export function counted(s: Spend): number {
  if (s.status === "void" || s.direction === "credit" || NOT_SPENDING.includes(s.category)) return 0;
  return s.my_share ?? s.amount;
}

/** "2:32 PM", for spends whose bank email gave the time. */
export function clock(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** "Sat 6 Dec, 2:32 PM" when the time is known, else "Sat 6 Dec". */
export function whenLabel(s: { spent_at: string; time_precision?: string | null }) {
  return s.time_precision === "exact" ? `${shortDate(s.spent_at)}, ${clock(s.spent_at)}` : shortDate(s.spent_at);
}

export function shortDate(iso: string) {
  const d = new Date(iso);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${days[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]}`;
}

export function ago(iso: string) {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

export const SOURCE_LABEL: Record<string, string> = { gmail: "Gmail", chat: "Chat", app: "Added by you", manual: "Added by you" };
