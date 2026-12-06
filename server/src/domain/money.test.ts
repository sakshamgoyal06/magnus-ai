import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainOutput, LogSpend } from "../ai/brain.js";
import { quickSpend } from "../ai/fastpath.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import type { Google, MailMessage } from "../google/google.js";
import { processCapture, undoCapture } from "./captures.js";
import { activity, baseline, decideSubscription, highlights, moneyContext, moneySummary, monthLetter, recurring } from "./money.js";
import {
  detachEvidence, editSpend, getSpend, logSpend, mergeSpends, monthSpends, separateSpend, spendDetail, syncGmailSpends, upiRef,
} from "./spends.js";

// Made-up alerts in the usual formats (no real account data).
let db: Db;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

function gmail(mails: Record<string, MailMessage>) {
  const res: Record<string, string> = {};
  return {
    searchMail: async () => Object.keys(mails), readMail: async (id: string) => mails[id],
    resource: async (k: string) => res[k] ?? null, setResource: async (k: string, v: string) => { res[k] = v; },
  } as unknown as Google;
}
const ctx = { today: "2026-12-05", timeZone: "Asia/Kolkata", now: new Date("2026-12-05T09:00:00Z") };
const opts = { userId: "u1", refKey: "k" };

describe("UPI references", () => {
  it("finds the 12-digit reference in common formats", () => {
    expect(upiRef("Your UPI transaction reference number is 123456789012.")).toBe("123456789012");
    expect(upiRef("ICICI Bank Acct XX123 debited; BLINKIT credited. UPI:223456789012. Call 18002662")).toBe("223456789012");
    expect(upiRef("UPI/P2M/323456789012/NETFLIX COM")).toBe("323456789012");
    expect(upiRef("trf to RAPIDO Refno 423456789012. If not u?")).toBe("423456789012");
    expect(upiRef("Rs 472 spent on card ending 4321 at ZOMATO")).toBeNull();
  });

  it("merges the bank and PhonePe emails for one payment, keeps two payments of the same amount apart", async () => {
    const g = gmail({
      a: { id: "a", at: "2026-12-02T10:00:00Z", from: "alerts@hdfcbank.net", subject: "UPI txn", text: "Rs.100.00 has been debited from account **1234 to VPA chai@ybl CHAI POINT on 02-12-26. Your UPI transaction reference number is 111111111111." },
      b: { id: "b", at: "2026-12-02T10:30:00Z", from: "noreply@phonepe.com", subject: "Paid", text: "You paid ₹100 to CHAI POINT. UPI Ref No 111111111111" },
      c: { id: "c", at: "2026-12-02T10:01:00Z", from: "alerts@hdfcbank.net", subject: "UPI txn", text: "Rs.100.00 has been debited from account **1234 to VPA chai@ybl CHAI POINT on 02-12-26. Your UPI transaction reference number is 222222222222." },
    });
    const r = await syncGmailSpends(db, g, null, opts);
    expect(r).toMatchObject({ added: 2, duplicates: 1 });
    const m = await monthSpends(db, "2026-12", "Asia/Kolkata");
    expect(m.spent).toBe(200);
    const withTwo = (await Promise.all(m.spends.map((s) => spendDetail(db, s.id)))).find((d) => d!.evidence.length === 2)!;
    expect(withTwo.evidence.map((e) => e.sender).sort()).toEqual(["HDFC Bank", "PhonePe"]);
    expect(JSON.stringify(withTwo)).not.toContain("111111111111");
  });
});

describe("spends you tell Magnus about", () => {
  it("joins a later bank email: your why, the bank's amount and time", async () => {
    const said = await logSpend(db, { amount: 450, merchant: "Third Wave", reason: "client meeting", category: "food", source: "chat", originalText: "450 lunch with Rohan" }, ctx);
    expect(said.outcome).toBe("added");
    const g = gmail({
      m: { id: "m", at: "2026-12-05T08:12:00Z", from: "alerts@hdfcbank.net", subject: "Card txn", text: "Rs 472.00 spent on your HDFC Bank Credit Card ending 4321 at THIRD WAVE COFFEE on 05-12-2026." },
    });
    expect(await syncGmailSpends(db, g, null, opts)).toMatchObject({ merged: 1, added: 0 });
    const s = (await getSpend(db, said.spend.id))!;
    expect(s).toMatchObject({ amount: 472, reason: "client meeting", category: "food", account: "4321", time_precision: "exact" });
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spent).toBe(472);
  });

  it("asks when only the amount and day tie a chat note to a bank email, and Same keeps the bank's row", async () => {
    const said = await logSpend(db, { amount: 180, merchant: "nearby vendor", reason: "this week's groceries", category: "groceries", spentOn: "2026-12-05", source: "chat" }, ctx);
    const g = gmail({
      m: { id: "m", at: "2026-12-05T07:00:00Z", from: "alerts@federalbank.co.in", subject: "Your transaction was successful", text: "Amount ₹180.00 Merchant S S Fruits Not you? Head to Support on the Scapia app." },
    });
    await syncGmailSpends(db, g, null, opts);
    const [bank] = await db.query<{ id: string; status: string; duplicate_of: string }>(`select id, status, duplicate_of from spends where source = 'gmail'`);
    expect(bank).toMatchObject({ status: "possible_duplicate", duplicate_of: said.spend.id });
    expect((await activity(db, { filter: "review" })).map((r) => r.id)).toContain(bank.id);
    const kept = (await mergeSpends(db, bank.id, said.spend.id))!;
    expect(kept).toMatchObject({ id: bank.id, merchant: "S S Fruits", reason: "this week's groceries", status: "confirmed" });
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spent).toBe(180);
  });

  it("adds the why to a bank email already in, and Undo puts it back", async () => {
    await syncGmailSpends(db, gmail({
      m: { id: "m", at: "2026-12-05T07:00:00Z", from: "alerts@hdfcbank.net", subject: "UPI txn", text: "Rs.2000.00 has been debited from account **1234 to VPA blinkit@icici BLINKIT on 05-12-26." },
    }), null, opts);
    const brain: Brain = {
      process: async (): Promise<BrainOutput> => ({
        reply: null, invalid: 0,
        actions: [{ tool: "log_spend", input: { ...quickSpend("2k grocery")!, merchant: "Blinkit", reason: "weekly groceries" } as LogSpend }],
      }),
    };
    const r = await processCapture({ db, brain, transcriber: null, timeZone: "Asia/Kolkata", now: () => ctx.now }, { clientId: "c1", kind: "text", text: "2k grocery Blinkit se" });
    expect(r.cards[0]).toMatchObject({ kind: "spend", outcome: "merged", bankAmount: 2000, sender: "HDFC Bank" });
    const m = await monthSpends(db, "2026-12", "Asia/Kolkata");
    expect(m.spends).toHaveLength(1);
    expect(m.spends[0]).toMatchObject({ reason: "weekly groceries", reason_by: "you" });
    await undoCapture(db, r.captureId, "Asia/Kolkata");
    const after = (await monthSpends(db, "2026-12", "Asia/Kolkata")).spends[0];
    expect(after.reason).toBeNull();
    expect((await spendDetail(db, after.id))!.evidence).toHaveLength(1);
  });

  it("counts your share of a split, and asks about a second identical note", async () => {
    await logSpend(db, { amount: 3000, reason: "dinner", category: "food", myShare: 1000, splitWith: "Aman, Rohan", source: "chat" }, ctx);
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spent).toBe(1000);
    const a = await logSpend(db, { amount: 100, reason: "chai", category: "food", source: "chat" }, ctx);
    const b = await logSpend(db, { amount: 100, reason: "chai", category: "food", source: "chat" }, ctx);
    expect(a.outcome).toBe("added");
    expect(b.outcome).toBe("possible_duplicate");
    expect((await activity(db, { filter: "review" })).map((s) => s.id)).toEqual([b.spend.id]);
    await mergeSpends(db, b.spend.id, a.spend.id);
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spent).toBe(1100);
    const c = await logSpend(db, { amount: 100, reason: "chai", category: "food", source: "chat" }, ctx);
    await separateSpend(db, c.spend.id);
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spent).toBe(1200);
    expect(await activity(db, { filter: "review" })).toHaveLength(0);
  });

  it("a wrong merge can be undone by taking the email out", async () => {
    const said = await logSpend(db, { amount: 500, merchant: "Amazon", reason: "book", source: "chat" }, ctx);
    await syncGmailSpends(db, gmail({
      m: { id: "m", at: "2026-12-05T08:00:00Z", from: "alerts@hdfcbank.net", subject: "Card txn", text: "Rs 500.00 spent on your HDFC Bank Credit Card ending 4321 at AMAZON on 05-12-2026." },
    }), null, opts);
    const d = (await spendDetail(db, said.spend.id))!;
    const mail = d.evidence.find((e) => e.source === "gmail")!;
    const own = await detachEvidence(db, mail.id);
    expect(own!.id).not.toBe(said.spend.id);
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spent).toBe(1000);
  });
});

describe("refunds, reversals, cash", () => {
  it("a refund takes away from its category; a same-week reversal cancels both", async () => {
    await syncGmailSpends(db, gmail({
      p: { id: "p", at: "2026-12-01T08:00:00Z", from: "alerts@hdfcbank.net", subject: "Card txn", text: "Rs 2,000.00 spent on your HDFC Bank Credit Card ending 4321 at MYNTRA on 01-12-2026." },
      r: { id: "r", at: "2026-12-04T08:00:00Z", from: "alerts@hdfcbank.net", subject: "Refund processed", text: "A refund of ₹ 800 has been credited to your card ending 4321 from MYNTRA." },
      u: { id: "u", at: "2026-12-02T08:00:00Z", from: "alerts@hdfcbank.net", subject: "UPI txn", text: "Rs.300.00 has been debited from account **1234 to VPA shop@ybl CORNER SHOP on 02-12-26." },
      v: { id: "v", at: "2026-12-02T09:00:00Z", from: "alerts@hdfcbank.net", subject: "Amount reversed", text: "Rs.300.00 has been reversed and credited to account **1234 from CORNER SHOP." },
    }), null, opts);
    const m = await monthSpends(db, "2026-12", "Asia/Kolkata");
    expect(m.spent).toBe(1200);
    expect(m.byCategory).toEqual([{ category: "shopping", amount: 1200 }]);
    expect(m.received).toBe(0);
  });

  it("cash you log comes out of the ATM withdrawal, not on top of it", async () => {
    await syncGmailSpends(db, gmail({
      atm: { id: "atm", at: "2026-12-01T08:00:00Z", from: "alerts@hdfcbank.net", subject: "Txn alert", text: "Rs.2000.00 withdrawn at ATM from account **1234 on 01-12-26." },
    }), null, opts);
    await logSpend(db, { amount: 300, reason: "vegetables", category: "groceries", paidVia: "cash", source: "chat" }, ctx);
    const m = await monthSpends(db, "2026-12", "Asia/Kolkata");
    expect(m.spent).toBe(2000);
    expect(m.byCategory).toEqual([{ category: "cash", amount: 1700 }, { category: "groceries", amount: 300 }]);
  });
});

describe("floor, usual, insights", () => {
  async function month(m: string, rent: number, food: number) {
    for (const [cat, amt, day] of [["rent", rent, "02"], ["food", food, "10"], ["entertainment", 649, "15"]] as const) {
      await logSpend(db, { amount: amt, merchant: cat === "entertainment" ? "Netflix" : cat === "rent" ? "Landlord" : "Swiggy", category: cat, spentOn: `${m}-${day}`, source: "app" }, ctx);
    }
  }
  it("works out floor and usual from recent months, pace, and the letter", async () => {
    await month("2026-09", 20000, 4000);
    await month("2026-10", 20000, 6000);
    await month("2026-11", 20000, 5000);
    await logSpend(db, { amount: 7000, merchant: "Swiggy", category: "food", spentOn: "2026-12-03", source: "app" }, ctx);
    const b = await baseline(db, "2026-12", "Asia/Kolkata");
    expect(b).toMatchObject({ floor: 20000, usual: 25649, months: 3 });
    const s = await moneySummary(db, "2026-12-05", "Asia/Kolkata");
    expect(s.spent).toBe(7000);
    expect(s.notes[0]).toMatch(/Eating out is ₹7,000 already/);
    expect(s.safeThisWeek).toBeGreaterThan(0);
    const rec = await recurring(db, "2026-12-05", "Asia/Kolkata");
    expect(rec.map((r) => r.merchant).sort()).toEqual(["Landlord", "Netflix"]);
    const letter = await monthLetter(db, "2026-11", "2026-12-05", "Asia/Kolkata");
    expect(letter.subscriptions.map((x) => x.merchant)).toEqual(["Netflix"]);
    expect(letter.headline).toMatch(/₹25,649 spent/);
    expect(await moneyContext(db, "2026-12-05", "Asia/Kolkata")).toMatch(/usual month ₹25,649/);
    // Cancelled, then charged again: Magnus says so.
    const netflix = rec.find((r) => r.merchant === "Netflix")!;
    await decideSubscription(db, netflix.key, "cancel");
    await db.query(`update spend_rules set updated_at = '2026-11-20' where merchant_key = $1`, [netflix.key]);
    await logSpend(db, { amount: 649, merchant: "Netflix", category: "entertainment", spentOn: "2026-12-04", source: "app" }, ctx);
    expect((await moneySummary(db, "2026-12-05", "Asia/Kolkata")).notes[0]).toMatch(/Netflix charged ₹649 again after you chose to cancel/);
  });

  it("remembers essential per merchant and highlights what was read in an email", async () => {
    const a = await logSpend(db, { amount: 1500, merchant: "Cult", category: "health", source: "app" }, ctx);
    await editSpend(db, a.spend.id, { essential: false });
    const b = await logSpend(db, { amount: 1500, merchant: "Cult", source: "app", spentOn: "2026-12-01" }, ctx);
    expect(b.spend.essential).toBe(false);
    expect(highlights({ text: "Rs 2,340.00 spent on card ending 4321 at ZOMATO" }, { amount: 2340, merchant_raw: "ZOMATO", account: "4321" }))
      .toEqual(["Rs 2,340.00", "ZOMATO", "4321"]);
  });
});
