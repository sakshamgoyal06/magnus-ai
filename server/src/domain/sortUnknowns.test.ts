import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import type { Google } from "../google/google.js";
import { monthInsights } from "./insights.js";
import { editSpend } from "./spends.js";
import { claudeSort, sortSpends, unknownSpends, type Classified } from "./sortUnknowns.js";

let db: ScopedDb;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

async function spend(amount: number, merchant: string | null, at: string, gmailId: string | null = null) {
  const [r] = await db.query<{ id: string }>(
    `insert into spends (source, direction, amount, merchant, merchant_key, category, spent_at, kind, gmail_id)
     values ('gmail', 'debit', $1, $2, lower($2), 'other', $3, 'purchase', $4) returning id`, [amount, merchant, at, gmailId],
  );
  return r.id;
}

describe("sort unknowns", () => {
  it("groups by payee, most frequent first, and one answer files the group and teaches the payee", async () => {
    const a = [await spend(40, "Ravi Pan", "2026-12-01T08:00:00Z"), await spend(60, "Ravi Pan", "2026-12-02T08:00:00Z"), await spend(20, "Ravi Pan", "2026-12-03T08:00:00Z")];
    await spend(500, "Acme", "2026-12-04T08:00:00Z");
    const u = await unknownSpends(db);
    expect(u.groups.map((g) => [g.merchant, g.count, g.amount])).toEqual([["Ravi Pan", 3, 120], ["Acme", 1, 500]]);
    const r = await sortSpends(db, a, { category: "food", always: true, reason: "paan" });
    expect(r.sorted).toBe(3);
    expect((await unknownSpends(db)).groups.map((g) => g.merchant)).toEqual(["Acme"]);
    expect(await db.query(`select category from spend_rules where merchant_key = 'ravi pan'`)).toEqual([{ category: "food" }]);
    const [acme] = (await unknownSpends(db)).groups;
    await sortSpends(db, acme.spends.map((s) => s.id), { notSpending: true });
    expect((await unknownSpends(db)).total).toBe(0);
  });

  it("Other is an answer: the payee leaves the list, its next spend too, and Undo brings it back", async () => {
    const a = [await spend(38, "Tea Stall", "2026-12-01T08:00:00Z"), await spend(40, "Tea Stall", "2026-12-02T08:00:00Z")];
    const r = await sortSpends(db, a, { category: "other", always: true, essential: false, reason: "tea" });
    expect((await unknownSpends(db)).total).toBe(0);
    await spend(55, "Tea Stall", "2026-12-03T08:00:00Z");
    expect((await unknownSpends(db)).total).toBe(0);
    expect((await monthInsights(db, "2026-12", "Asia/Kolkata")).unknown.count).toBe(0);
    for (const [i, b] of r.before.entries()) await editSpend(db, b.id, { category: b.category, justThis: true, ...(i === 0 ? { restoreRule: r.ruleUndo } : {}) });
    expect((await unknownSpends(db)).total).toBe(3);
  });

  it("Other for just this one leaves the payee's other spends on the list", async () => {
    const one = await spend(38, "Tea Stall", "2026-12-01T08:00:00Z");
    const two = await spend(40, "Tea Stall", "2026-12-02T08:00:00Z");
    const none = await spend(90, null, "2026-12-03T08:00:00Z");
    await sortSpends(db, [one], { category: "other", always: false });
    await sortSpends(db, [none], { category: "other" });
    expect((await unknownSpends(db)).groups.flatMap((g) => g.spends.map((s) => s.id))).toEqual([two]);
  });

  it("a note without a category keeps a spend on the list", async () => {
    const id = await spend(38, "Tea Stall", "2026-12-01T08:00:00Z");
    await editSpend(db, id, { reason: "tea" });
    expect((await unknownSpends(db)).total).toBe(1);
  });

  it("Claude being sure it's Other files nothing", async () => {
    await spend(38, "Tea Stall", "2026-12-01T08:00:00Z", "m1");
    const ai = { read: async () => null, classify: async (): Promise<Classified> => ({ kind: "person", payee: null, category: "other", confidence: 0.95, reason: "A person" }) };
    const g = { readMail: async (id: string) => ({ id, at: "2026-12-01T08:00:00Z", from: "a@hdfcbank.net", subject: "UPI", text: "Rs 38 paid" }) } as unknown as Google;
    expect(await claudeSort(db, g, ai, { today: "2026-12-20" })).toMatchObject({ filed: 0, suggested: 1 });
    expect((await unknownSpends(db)).total).toBe(1);
  });

  it("Claude files sure answers once per payee and leaves unsure ones as a suggestion", async () => {
    await spend(40, "Ravi Pan", "2026-12-01T08:00:00Z", "m1");
    await spend(60, "Ravi Pan", "2026-12-02T08:00:00Z", "m2");
    const unsure = await spend(900, "Meera S", "2026-12-03T08:00:00Z", "m3");
    const junk = await spend(99, "Promo", "2026-12-04T08:00:00Z", "m4");
    const asked: string[] = [];
    const ai = {
      read: async () => null,
      classify: async (x: { payee: string | null }): Promise<Classified> => {
        asked.push(x.payee ?? "");
        if (x.payee === "Ravi Pan") return { kind: "person", payee: "Ravi pan shop", category: "food", confidence: 0.92, reason: "Small amounts to a pan shop" };
        if (x.payee === "Promo") return { kind: "not_a_transaction", payee: null, category: "other", confidence: 0.95, reason: "An offer" };
        return { kind: "person", payee: null, category: "home", confidence: 0.5, reason: "Maybe a cook" };
      },
    };
    const g = { readMail: async (id: string) => ({ id, at: "2026-12-01T08:00:00Z", from: "a@hdfcbank.net", subject: "UPI", text: "Rs 40 paid" }) } as unknown as Google;
    const r = await claudeSort(db, g, ai, { today: "2026-12-20" });
    expect(r).toMatchObject({ filed: 2, suggested: 1, removed: 1 });
    expect(asked.filter((p) => p === "Ravi Pan")).toHaveLength(1);
    const u = await unknownSpends(db);
    expect(u.groups.map((x) => x.spends[0].id)).toEqual([unsure]);
    expect(u.groups[0].suggestion).toMatchObject({ category: "home" });
    expect(await db.query(`select deleted_at is not null as gone from spends where id = $1`, [junk])).toEqual([{ gone: true }]);
  });
});
