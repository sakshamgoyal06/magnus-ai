import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import type { Google } from "../google/google.js";
import { checkGmail, checkNewSpends, markAlertSeen, unseenAlerts, unusualReason } from "./moneyAlerts.js";

let db: ScopedDb;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

async function spend(amount: number, merchant: string, category: string, at: string) {
  const [r] = await db.query<{ id: string }>(
    `insert into spends (source, direction, amount, merchant, merchant_key, category, spent_at, kind)
     values ('gmail', 'debit', $1, $2, lower($2), $3, $4, 'purchase') returning id`, [amount, merchant, category, at],
  );
  return r.id;
}

describe("money alerts", () => {
  it("flags big, unusual and double charges once, and the phone marks them seen", async () => {
    for (let i = 1; i <= 6; i++) await spend(300, "swiggy", "food", `2026-12-0${i}T08:00:00Z`);
    const big = await spend(12000, "acme", "other", "2026-12-10T08:00:00Z");
    const odd = await spend(2400, "swiggy", "food", "2026-12-10T09:00:00Z");
    const small = await spend(250, "swiggy", "food", "2026-12-10T10:00:00Z");
    expect(await checkNewSpends(db, [big, odd, small])).toBe(2);
    expect(await checkNewSpends(db, [big, odd, small])).toBe(0);
    const alerts = await unseenAlerts(db);
    expect(alerts.map((a) => [a.kind, a.title])).toEqual([
      ["big_spend", "₹12,000 just went out"],
      ["unusual", "₹2,400 to swiggy"],
    ]);
    expect(alerts[1].body).toBe("That's 8× your usual eating out.");
    await markAlertSeen(db, alerts[0].id);
    expect(await unseenAlerts(db)).toHaveLength(1);

    const twin = await spend(250, "swiggy", "food", "2026-12-10T10:30:00Z");
    await checkNewSpends(db, [twin]);
    expect((await unseenAlerts(db)).map((a) => a.kind)).toContain("double_charge");
  });

  it("doesn't call money moved between your accounts unusual", () => {
    const h = { usual: new Map() };
    expect(unusualReason({ amount: 50000, my_share: null, category: "transfers", direction: "debit", status: "confirmed", kind: "transfer", deleted_at: null }, h)).toBeNull();
    expect(unusualReason({ amount: 50000, my_share: null, category: "bills", direction: "debit", status: "confirmed", kind: "purchase", deleted_at: null }, h)).toBe("big");
  });

  it("asks for a reconnect once when Google ends the sign-in", async () => {
    const g = { status: async () => ({ needsReconnect: true, needsReconnectSince: "2026-12-13T10:00:00Z", features: { gmail: false } }) } as unknown as Google;
    expect(await checkGmail(db, g)).toBe("gmail_reconnect");
    await checkGmail(db, g);
    const a = await unseenAlerts(db);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ kind: "gmail_reconnect", url: "lifeos://settings" });
  });

  it("says when bank emails stop coming although they usually come daily", async () => {
    const id = await spend(100, "x", "food", "2026-12-01T08:00:00Z");
    for (let d = 1; d <= 15; d++) {
      await db.query(`insert into spend_evidence (spend_id, source, at, amount, direction) values ($1, 'gmail', $2, 100, 'debit')`,
        [id, `2026-12-${String(d).padStart(2, "0")}T08:00:00Z`]);
    }
    const g = { status: async () => ({ needsReconnect: false, features: { gmail: true } }) } as unknown as Google;
    expect(await checkGmail(db, g, new Date("2026-12-16T08:00:00Z"))).toBeNull();
    expect(await checkGmail(db, g, new Date("2026-12-18T09:00:00Z"))).toBe("gmail_quiet");
  });
});
