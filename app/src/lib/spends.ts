import { request } from "./api";
import { emit } from "./bus";
export { monthLabel, rupees, shiftMonth } from "./money";

/** Spends read from bank and card alert emails in Gmail (the server reads them every hour). */
export const SPEND_CATEGORIES = [
  "food", "groceries", "shopping", "travel", "fuel", "bills", "rent", "health", "entertainment",
  "education", "investments", "people", "transfers", "cash", "other",
] as const;
export type SpendCategory = (typeof SPEND_CATEGORIES)[number];

export const CATEGORY_META: Record<SpendCategory, { label: string; icon: string }> = {
  food: { label: "Food", icon: "🍜" }, groceries: { label: "Groceries", icon: "🛒" }, shopping: { label: "Shopping", icon: "🛍️" },
  travel: { label: "Travel", icon: "🛺" }, fuel: { label: "Fuel", icon: "⛽" }, bills: { label: "Bills", icon: "💡" },
  rent: { label: "Rent", icon: "🏠" }, health: { label: "Health", icon: "💊" }, entertainment: { label: "Fun", icon: "🎬" },
  education: { label: "Learning", icon: "📚" }, investments: { label: "Investments", icon: "📈" }, people: { label: "People", icon: "🤝" },
  transfers: { label: "Transfers", icon: "🔁" }, cash: { label: "Cash", icon: "💵" }, other: { label: "Other", icon: "•" },
};
/** Not counted as spending: moving money between your own accounts, paying the card bill, investing. */
export const NOT_SPENDING: SpendCategory[] = ["transfers", "investments"];

export interface Spend {
  id: string; source: "gmail" | "manual"; direction: "debit" | "credit"; amount: number; currency: string;
  merchant: string | null; category: SpendCategory; account: string | null; bank: string | null; spent_at: string;
  original_text: string | null; parsed_by: "code" | "ai"; edited_at: string | null; deleted_at: string | null;
}
export interface SpendMonth {
  month: string; spent: number; received: number; byCategory: { category: SpendCategory; amount: number }[];
  spends: Spend[]; trend: { month: string; spent: number }[]; lastSync: string | null;
}
export interface SyncResult { checked: number; added: number; byAi: number; skipped: number; duplicates: number }

export const spendsApi = {
  month: (month: string) => request<SpendMonth>(`/v1/spends?month=${month}`),
  async sync() {
    const r = await request<SyncResult>("/v1/spends/sync", { method: "POST", json: {}, timeoutMs: 120_000 });
    emit("spends");
    return r;
  },
  async edit(id: string, b: { category?: SpendCategory; amount?: number; merchant?: string | null; direction?: "debit" | "credit"; justThis?: boolean }) {
    const r = await request<{ spend: Spend; alsoMoved: number }>(`/v1/spends/${id}`, { method: "PATCH", json: b });
    emit("spends");
    return r;
  },
  async remove(id: string) {
    const r = await request<Spend>(`/v1/spends/${id}`, { method: "DELETE" });
    emit("spends");
    return r;
  },
  async restore(id: string) {
    const r = await request<Spend>(`/v1/spends/${id}/restore`, { method: "POST", json: {} });
    emit("spends");
    return r;
  },
};
