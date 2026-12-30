import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { monthInsights } from "./insights.js";
import { editSpend } from "./spends.js";

let db: ScopedDb;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

async function spend(amount: number, merchant: string | null, category: string, at: string, kind = "purchase") {
  await db.query(
    `insert into spends (source, direction, amount, merchant, merchant_key, category, spent_at, kind)
     values ('gmail', 'debit', $1, $2, lower($2), $3, $4, $5)`, [amount, merchant, category, at, kind],
  );
}

describe("month insights", () => {
  it("gives the biggest spends and payees, what stands out, what's unknown and what only moved", async () => {
    for (let d = 1; d <= 6; d++) await spend(300, "Swiggy", "food", `2026-11-0${d}T08:00:00Z`);
    await spend(400, "Swiggy", "food", "2026-12-02T08:00:00Z");
    await spend(350, "Swiggy", "food", "2026-12-03T08:00:00Z");
    await spend(2500, "Swiggy", "food", "2026-12-04T08:00:00Z");
    await spend(15000, "Acme", "shopping", "2026-12-05T08:00:00Z");
    await spend(700, "Ravi Kumar", "other", "2026-12-06T08:00:00Z");
    await spend(20000, "slice", "transfers", "2026-12-07T08:00:00Z", "transfer");
    const i = await monthInsights(db, "2026-12", "Asia/Kolkata");
    expect(i.top.map((x) => x.amount)).toEqual([15000, 2500, 700, 400, 350]);
    expect(i.payees[0]).toMatchObject({ merchant: "Acme", amount: 15000 });
    expect(i.payees[1]).toMatchObject({ count: 3, amount: 3250 });
    expect(Object.values(i.flags).sort()).toEqual(["8× your usual eating out", "big"]);
    expect(i.unknown).toEqual({ count: 1, amount: 700 });
    expect(i.moved).toBe(20000);
  });

  it("a big spend stops standing out once the person has explained it, not when Claude has", async () => {
    await spend(40000, "Landlord", "other", "2026-12-05T08:00:00Z");
    await spend(20000, "Acme", "other", "2026-12-06T08:00:00Z");
    const ids = Object.fromEntries((await db.query<{ id: string; merchant: string }>(`select id, merchant from spends`)).map((r) => [r.merchant, r.id]));
    const flags = async () => Object.keys((await monthInsights(db, "2026-12", "Asia/Kolkata")).flags).sort();
    expect(await flags()).toEqual(Object.values(ids).sort());
    await editSpend(db, ids.Acme, { category: "shopping" });
    await db.query(`update spends set reason = 'Looks like a shop', reason_by = 'magnus' where id = $1`, [ids.Acme]);
    await editSpend(db, ids.Landlord, { category: "rent", reason: "Rent" });
    expect(await flags()).toEqual([ids.Acme]);
    await editSpend(db, ids.Acme, { reason: "New chair" });
    expect(await flags()).toEqual([]);
    expect((await monthInsights(db, "2026-12", "Asia/Kolkata")).top[0].amount).toBe(40000);
  });
});
