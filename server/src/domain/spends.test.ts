import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import type { Google, MailMessage } from "../google/google.js";
import { bankFrom, editSpend, excerpt, guessCategory, merchantKey, monthSpends, monthTotals, parseAlert, setSpendDeleted, syncGmailSpends } from "./spends.js";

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

// More made-up samples in the shapes Indian banks and apps send. [subject, body, expected]
const FORMATS: [string, string, { amount: number; direction: "debit" | "credit"; merchant: RegExp | null; account?: string }][] = [
  ["Alert : Update on your HDFC Bank Credit Card", "Thank you for using your HDFC Bank Credit Card ending 4321 for Rs 2,340.00 at ZOMATO on 01-12-2026 21:10:05.", { amount: 2340, direction: "debit", merchant: /ZOMATO/, account: "4321" }],
  ["Transaction Alert", "Rs.500.00 is debited from your HDFC Bank Credit Card ending 4321 towards UBER INDIA on 01 Dec, 2026 at 09:15:00.", { amount: 500, direction: "debit", merchant: /UBER INDIA/ }],
  ["ICICI Bank Acct debited", "ICICI Bank Acct XX123 debited for Rs 220.00 on 01-Dec-26; BLINKIT credited. UPI:123456789012. Call 18002662 for dispute.", { amount: 220, direction: "debit", merchant: /^BLINKIT$/, account: "123" }],
  ["Debit transaction alert", "INR 799.00 debited A/c no. XX5555 01-12-26 10:00:00 UPI/P2M/987654321098/NETFLIX COM Not you? Call us.", { amount: 799, direction: "debit", merchant: /NETFLIX/ }],
  ["SBI UPI", "Dear UPI user A/C X6789 debited by 150.0 on date 01Dec26 trf to RAPIDO Refno 123456789012. If not u? call 1800111109.", { amount: 150, direction: "debit", merchant: /^RAPIDO$/ }],
  ["Kotak UPI", "Sent Rs.1200.00 from Kotak Bank AC X2468 to rahul@okaxis on 01-12-26.UPI Ref 123456789012.", { amount: 1200, direction: "debit", merchant: /rahul@okaxis/ }],
  ["SBI Card transaction", "Rs.3,499.00 spent on your SBI Credit Card ending 1357 at MYNTRA on 01/12/26. Trxn. not done by you?", { amount: 3499, direction: "debit", merchant: /MYNTRA/ }],
  ["Money received", "Rs.2,000.00 credited to your A/c XX1111 on 01-12-26 by UPI from priya@okhdfcbank. Ref 123456789012.", { amount: 2000, direction: "credit", merchant: /priya@okhdfcbank/ }],
  ["Refund processed", "A refund of ₹ 649 has been credited to your card ending 2222 from AMAZON.", { amount: 649, direction: "credit", merchant: /AMAZON/ }],
];

describe("parseAlert formats", () => {
  it.each(FORMATS)("%s", (subject, body, want) => {
    const p = parseAlert(subject, body);
    expect(p).not.toBeNull();
    expect(p).toMatchObject({ amount: want.amount, direction: want.direction, ...(want.account ? { account: want.account } : {}) });
    if (want.merchant) expect(p!.merchant).toMatch(want.merchant);
  });
  it("skips failed payments, bill reminders and money requests", () => {
    expect(parseAlert("UPI transaction failed", "Your transaction of Rs 500 to SWIGGY has failed. Amount if debited will be reversed.")).toBeNull();
    expect(parseAlert("Payment due reminder", "Minimum amount due Rs 1,200 on your credit card.")).toBeNull();
    expect(parseAlert("Collect request", "rahul@okaxis has requested money Rs 300")).toBeNull();
  });
  it("treats a card bill payment as a transfer and a UPI handle as people", () => {
    expect(guessCategory("HDFC CARD", "Payment of Rs 12,000 received towards your HDFC Bank Credit Card")).toBe("transfers");
    expect(guessCategory("rahul@okaxis", "")).toBe("people");
    expect(guessCategory("swiggy@icici", "")).toBe("food");
  });
  it("keeps only a short excerpt and masks long numbers", () => {
    const e = excerpt(ALERTS.hdfcUpi[0], `${"Long marketing preamble. ".repeat(20)}${ALERTS.hdfcUpi[1]}`);
    expect(e).toContain("Rs.450.00");
    expect(e).not.toContain("123456789012");
    expect(e).not.toContain("preamble. Long");
    expect(e.length).toBeLessThan(260);
    expect(merchantKey("swiggy@icici")).toBe("swiggy");
    expect(merchantKey("SWIGGY")).toBe("swiggy");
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

    const seen: string[] = [];
    expect(await syncGmailSpends(db, fake, reader, { onProgress: (p) => seen.push(`${p.phase} ${p.done}/${p.total}`) })).toMatchObject({ added: 3, byAi: 1 });
    expect(seen).toContain("reading 4/4");
    expect(seen[seen.length - 1]).toBe("filing 4/4");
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

  it("merges the same payment mailed by two senders, and remembers category fixes", async () => {
    const mails: Record<string, MailMessage> = {
      a: { id: "a", at: "2026-12-02T10:00:00Z", from: "alerts@hdfcbank.net", subject: "UPI txn", text: "Rs.80.00 has been debited from account **1234 to VPA chai.point@ybl CHAI POINT on 02-12-26." },
      b: { id: "b", at: "2026-12-02T10:01:00Z", from: "noreply@phonepe.com", subject: "Paid", text: "You paid ₹80 to CHAI POINT." },
      c: { id: "c", at: "2026-11-20T10:00:00Z", from: "alerts@hdfcbank.net", subject: "UPI txn", text: "Rs.60.00 has been debited from account **1234 to VPA chai.point@ybl CHAI POINT on 20-11-26." },
    };
    const res: Record<string, string> = {};
    const fake = {
      searchMail: async () => Object.keys(mails), readMail: async (id: string) => mails[id],
      resource: async (k: string) => res[k] ?? null, setResource: async (k: string, v: string) => { res[k] = v; },
    } as unknown as Google;
    expect(await syncGmailSpends(db, fake, null)).toMatchObject({ added: 2, duplicates: 1 });
    const dec = await monthSpends(db, "2026-12", "Asia/Kolkata");
    expect(dec.spends).toHaveLength(1);
    expect(dec.spends[0]).toMatchObject({ merchant: "CHAI POINT", category: "food" });

    const fixed = await editSpend(db, dec.spends[0].id, { category: "entertainment" });
    expect(fixed).toMatchObject({ spend: { category: "entertainment" }, alsoMoved: 1 });
    const nov = await monthSpends(db, "2026-11", "Asia/Kolkata");
    expect(nov.spends[0].category).toBe("entertainment");

    // A new spend at the same place lands in the fixed category.
    mails.d = { id: "d", at: "2026-12-03T08:00:00Z", from: "alerts@hdfcbank.net", subject: "UPI txn", text: "Rs.90.00 has been debited from account **1234 to VPA chai.point@ybl CHAI POINT on 03-12-26." };
    await syncGmailSpends(db, fake, null);
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spends.map((s) => s.category)).toEqual(["entertainment", "entertainment"]);

    // "Just this one" doesn't touch the rule.
    const just = await editSpend(db, nov.spends[0].id, { category: "food", justThis: true });
    expect(just!.alsoMoved).toBe(0);

    expect(await monthTotals(db, "2026-12", "Asia/Kolkata", 3)).toEqual([
      { month: "2026-10", spent: 0 }, { month: "2026-11", spent: 60 }, { month: "2026-12", spent: 170 },
    ]);
  });
});
