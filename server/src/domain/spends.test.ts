import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import type { Google, MailMessage } from "../google/google.js";
import { bankFrom, guessCategory, monthSpends, parseAlert, setSpendDeleted, syncGmailSpends } from "./spends.js";

// Made-up alerts in the usual formats (no real account data).
const ALERTS = {
  hdfcUpi: ["You have done a UPI txn. Check details!", "Dear Customer, Rs.450.00 has been debited from account **1234 to VPA swiggy@icici SWIGGY on 02-12-26. Your UPI transaction reference number is 123456789012."],
  iciciCard: ["Transaction alert for your ICICI Bank Credit Card", "INR 1,299.00 spent using ICICI Bank Card XX9876 on 01-Dec-26 on AMAZON PAY INDIA. Avl Limit: INR 50,000.00."],
  axisCredit: ["Credit alert", "INR 25,000.00 credited to A/c no. XX5555 on 01-12-2026 by NEFT from ACME PVT LTD."],
  otp: ["OTP for transaction", "Your OTP is 123456 for Rs 500 at Flipkart"],
  offer: ["Exclusive offer on your card", "Get cashback upto Rs 500 on spends above Rs 5000."],
};

describe("parseAlert", () => {
  it("reads UPI debits, card spends and credits", () => {
    expect(parseAlert(...ALERTS.hdfcUpi)).toMatchObject({ amount: 450, direction: "debit", account: "1234" });
    expect(parseAlert(...ALERTS.hdfcUpi)!.merchant).toMatch(/swiggy/i);
    expect(parseAlert(...ALERTS.iciciCard)).toMatchObject({ amount: 1299, direction: "debit", account: "9876" });
    expect(parseAlert(...ALERTS.iciciCard)!.merchant).toMatch(/AMAZON PAY/);
    expect(parseAlert(...ALERTS.axisCredit)).toMatchObject({ amount: 25000, direction: "credit", account: "5555" });
  });
  it("ignores OTPs and offers", () => {
    expect(parseAlert(...ALERTS.otp)).toBeNull();
    expect(parseAlert(...ALERTS.offer)).toBeNull();
  });
  it("guesses a category and the bank", () => {
    expect(guessCategory("swiggy@icici SWIGGY", "")).toBe("food");
    expect(guessCategory("AMAZON PAY INDIA", "")).toBe("shopping");
    expect(guessCategory("UBER INDIA", "")).toBe("travel");
    expect(guessCategory(null, "something")).toBe("other");
    expect(bankFrom("HDFC Bank InstaAlerts <alerts@hdfcbank.net>")).toBe("HDFC Bank");
  });
});

describe("syncGmailSpends", () => {
  let db: Db;
  beforeEach(async () => { db = await createTestDb(); });
  afterEach(async () => { await db.close(); });

  it("adds each email once, uses the reader only for odd ones, and keeps a cursor", async () => {
    const mails: Record<string, MailMessage> = {
      m1: { id: "m1", at: "2026-12-02T10:00:00Z", from: "alerts@hdfcbank.net", subject: ALERTS.hdfcUpi[0], text: ALERTS.hdfcUpi[1] },
      m2: { id: "m2", at: "2026-12-01T10:00:00Z", from: "credit_cards@icicibank.com", subject: ALERTS.iciciCard[0], text: ALERTS.iciciCard[1] },
      m3: { id: "m3", at: "2026-12-01T12:00:00Z", from: "alerts@kotak.com", subject: "Payment update", text: "A payment of ₹ 300 was made at the counter." },
      m4: { id: "m4", at: "2026-12-01T12:00:00Z", from: "alerts@kotak.com", subject: ALERTS.offer[0], text: "nothing here" },
    };
    const res: Record<string, string> = {};
    const fake = {
      searchMail: async () => Object.keys(mails),
      readMail: async (id: string) => mails[id],
      resource: async (k: string) => res[k] ?? null,
      setResource: async (k: string, v: string) => { res[k] = v; },
    } as unknown as Google;
    const read: string[] = [];
    const reader = { read: async (m: { subject: string }) => { read.push(m.subject); return { amount: 300, currency: "INR", direction: "debit" as const, merchant: "counter", account: null }; } };

    expect(await syncGmailSpends(db, fake, reader)).toMatchObject({ added: 3, byAi: 1 });
    expect(read).toEqual(["Payment update"]);
    expect(res["gmail.spends.after"]).toBeTruthy();
    expect(await syncGmailSpends(db, fake, reader)).toMatchObject({ added: 0 });

    const m = await monthSpends(db, "2026-12", "Asia/Kolkata");
    expect(m.spent).toBe(450 + 1299 + 300);
    expect(m.byCategory[0]).toEqual({ category: "shopping", amount: 1299 });
    expect(m.spends.find((s) => s.amount === 450)!.original_text).toContain("UPI txn");

    await setSpendDeleted(db, m.spends[0].id, true);
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spends).toHaveLength(2);
  });
});
