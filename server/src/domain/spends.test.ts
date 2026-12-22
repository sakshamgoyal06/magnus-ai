import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import type { Google, MailMessage } from "../google/google.js";
import { bankFrom, editSpend, excerpt, guessCategory, isOwnName, merchantKey, monthSpends, monthTotals, parseAlert, READER_VERSION, rereadGmailSpends, setSpendDeleted, statedTime, syncGmailSpends, textRef, whenPaid } from "./spends.js";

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
    // "Always" is the default; "Just this one" afterwards puts the rule and the other spends back.
    const before = (await monthSpends(db, "2026-12", "Asia/Kolkata")).spends.map((x) => [x.id, x.category]);
    const target = before.find(([id]) => id !== dec.spends[0].id)![0] as string;
    const moved = await editSpend(db, target, { category: "travel" });
    expect(moved!.ruleUndo).toMatchObject({ hadRule: true, prev: "entertainment", to: "travel" });
    expect(moved!.alsoMoved).toBe(moved!.ruleUndo!.moved.length);
    await editSpend(db, target, { restoreRule: moved!.ruleUndo });
    const after = (await monthSpends(db, "2026-12", "Asia/Kolkata")).spends.map((x) => [x.id, x.id === target ? "entertainment" : x.category]);
    expect(after).toEqual(before);
    mails.e = { id: "e", at: "2026-12-04T08:00:00Z", from: "alerts@hdfcbank.net", subject: "UPI txn", text: "Rs.70.00 has been debited from account **1234 to VPA chai.point@ybl CHAI POINT on 04-12-26." };
    await syncGmailSpends(db, fake, null);
    expect((await monthSpends(db, "2026-12", "Asia/Kolkata")).spends.find((x) => x.amount === 70)!.category).toBe("entertainment");
  });
});

// Formats seen in real inboxes (Dec 2026), with made-up names, amounts and numbers.
describe("bank emails that were misread", () => {
  it("takes the card spend, not the available credit limit, and converts a dollar spend", () => {
    const r = parseAlert("Transaction alert for your ICICI Bank Credit Card",
      "Dear Customer, Your ICICI Bank Credit Card XX1111 has been used for a transaction of USD 20.00 on Nov 03, 2026 at 18:56:01. Info: ANTHROPIC. The Available Credit Limit on your card is INR 9,87,654.32 and Total Credit Limit is INR 10,00,000.00.");
    expect(r).toMatchObject({ amount: 1760, direction: "debit", merchant: "ANTHROPIC" });
    expect(parseAlert("Transaction alert for your ICICI Bank Credit Card",
      "Your ICICI Bank Credit Card XX1111 has been used for a transaction of INR 53.00 on Dec 06, 2026 at 08:55:17. Info: Blinkit. The Available Credit Limit on your card is INR 9,87,654.32."))
      .toMatchObject({ amount: 53, merchant: "Blinkit" });
  });

  it("skips promos and pre-debit notices", () => {
    expect(parseAlert("Every EMI = 0 Processing Fee 🤑", "That&#39;s ₹399 saved, every single time you convert a purchase to EMI.")).toBeNull();
    expect(parseAlert("Your savings account interest rate is X", "Here's what ₹10,000 could earn in a year: At 2.5% p.a.: ₹250")).toBeNull();
    expect(parseAlert("Upcoming payment notification: Standing Instructions on your ICICI Bank Credit Card",
      "Your payment of INR 699.04 towards ElevenLabs through Standing Instruction AbC123 is due on 26/11/2026 and will be debited from your ICICI Bank Credit Card 1111.")).toBeNull();
  });

  it("reads the merchant line on Scapia, the name on HDFC UPI, and the payee on slice", () => {
    expect(parseAlert("Your transaction was successful",
      "Your transaction was successful &#8202; &#8202; Amount &#8202; ₹180.00 &#8202; Merchant &#8202; S S Fruits &#8202; &#8202; Not you? Head to Support on the Scapia app or call 1800.")
    ).toMatchObject({ amount: 180, merchant: "S S Fruits" });
    expect(parseAlert("You have done a UPI txn. Check details!",
      "Dear Customer, Rs.3667.00 is debited from your account ending 1234 towards VPA ********99-2@ybl (RAVI KUMAR) on 03-12-26. UPI transaction reference number is 123456789012."))
      .toMatchObject({ amount: 3667, merchant: "RAVI KUMAR" });
    expect(parseAlert("₹300 debited from your slice account",
      "Hi, ₹300 debited from your slice account xx1234 via UPI. Transaction date 05-Dec-26 To RAMESH RRN 123456789012 Best, Team slice. To talk to us, drop a line at help@slice.bank.in"))
      .toMatchObject({ amount: 300, merchant: "RAMESH" });
    expect(parseAlert("Received ₹250 in your slice account",
      "You have received ₹250 via UPI in your slice bank account xx1234. Avl. Bal. ₹5,974.18 Transaction date 25-Nov-26 From ASHA RAO RRN 123456789012 Best, Team slice"))
      .toMatchObject({ amount: 250, direction: "credit", merchant: "ASHA RAO" });
  });

  it("reads ₹1,00,000 with invisible characters between the digits", () => {
    expect(parseAlert("Received ₹1,‌00,‌000 via NEFT", "You have received ₹1,‌00,‌000 via NEFT in your slice bank a/c xx1234!"))
      .toMatchObject({ amount: 100000, direction: "credit" });
  });

  it("categories from shop names, card bills and own-name transfers", () => {
    expect(guessCategory("Bikaner Misthan Bhandar", "")).toBe("food");
    expect(guessCategory("New Rawat Fruit And Vegetables", "")).toBe("groceries");
    expect(guessCategory("Hind Medical Store", "")).toBe("health");
    expect(guessCategory("Jayesh Filling Station", "")).toBe("fuel");
    expect(guessCategory("Mmt Passenger Railway", "")).toBe("travel");
    expect(guessCategory("Anthropic* Claude Sub", "")).toBe("bills");
    expect(guessCategory("slice small finance bank", "")).toBe("transfers");
    expect(isOwnName("MR ASHA RAO", "Asha Rao")).toBe(true);
    expect(isOwnName("ASHA RAO TRADERS PVT", "Asha Rao")).toBe(false);
  });

  it("an alert sent twice has the same text fingerprint; two NEFTs with different refs don't", () => {
    const a = textRef("Received ₹1,00,000 via NEFT Ref No. IN12345678901");
    expect(a).toBeTruthy();
    expect(textRef("Received ₹1,00,000 via NEFT Ref No. IN12345678901")).toBe(a);
    expect(textRef("Received ₹1,00,000 via NEFT Ref No. IN12345678902")).not.toBe(a);
    expect(textRef("Amount ₹60 Merchant Tea Stall")).toBeNull();
  });
});

describe("re-reading spends filed by the old reader", () => {
  let db: Db;
  beforeEach(async () => { db = await createTestDb(); });
  afterEach(async () => { await db.close(); });

  it("removes promos, joins an alert sent twice, and fixes shop, category and amount", async () => {
    const mails: Record<string, MailMessage> = {
      p1: { id: "p1", at: "2026-11-02T10:00:00Z", from: "alerts@federalbank.co.in", subject: "Every EMI = 0 Processing Fee", text: "That's ₹399 saved, every single time." },
      d1: { id: "d1", at: "2026-12-06T15:47:54Z", from: "credit_cards@icicibank.com", subject: "Transaction alert for your ICICI Bank Credit Card", text: "Your ICICI Bank Credit Card XX1111 has been used for a transaction of INR 53.00 on Dec 06, 2026 at 08:55:17. Info: Blinkit. The Available Credit Limit on your card is INR 9,87,654.32." },
      d2: { id: "d2", at: "2026-12-06T15:47:54Z", from: "credit_cards@icicibank.com", subject: "Transaction alert for your ICICI Bank Credit Card", text: "Your ICICI Bank Credit Card XX1111 has been used for a transaction of INR 53.00 on Dec 06, 2026 at 08:55:17. Info: Blinkit. The Available Credit Limit on your card is INR 9,87,654.32." },
      s1: { id: "s1", at: "2026-12-06T15:00:00Z", from: "alerts@federalbank.co.in", subject: "Your transaction was successful", text: "Amount &#8202; ₹180.00 &#8202; Merchant &#8202; S S Fruits &#8202; Not you? Head to Support on the Scapia app." },
      l1: { id: "l1", at: "2026-11-03T13:00:00Z", from: "credit_cards@icicibank.com", subject: "Transaction alert for your ICICI Bank Credit Card", text: "Your ICICI Bank Credit Card XX1111 has been used for a transaction of USD 20.00 on Nov 03, 2026 at 18:56:01. Info: ANTHROPIC. The Available Credit Limit on your card is INR 9,87,654.32." },
    };
    const old: [string, number, string, string, string][] = [
      ["p1", 399, "Support", "other", "purchase"], ["d1", 53, "Blinkit", "cash", "cash_withdrawal"], ["d2", 53, "Blinkit", "cash", "cash_withdrawal"],
      ["s1", 180, "Support", "other", "purchase"], ["l1", 987654.32, "ANTHROPIC", "cash", "cash_withdrawal"],
    ];
    for (const [id, amount, merchant, category, kind] of old) {
      const [row] = await db.query<{ id: string }>(
        `insert into spends (gmail_id, source, direction, amount, currency, merchant, category, kind, spent_at) values ($1, 'gmail', 'debit', $2, 'INR', $3, $4, $5, $6) returning id`,
        [id, amount, merchant, category, kind, mails[id].at],
      );
      await db.query(`insert into spend_evidence (spend_id, source, gmail_id, at, amount, direction) values ($1, 'gmail', $2, $3, $4, 'debit')`, [row.id, id, mails[id].at, amount]);
    }
    const res: Record<string, string> = {};
    const fake = { readMail: async (id: string) => mails[id], resource: async (k: string) => res[k] ?? null, setResource: async (k: string, v: string) => { res[k] = v; } } as unknown as Google;
    expect(await rereadGmailSpends(db, fake, { userId: "u1", refKey: "k" })).toMatchObject({ checked: 5, removed: 1, duplicates: 1, fixed: 3 });
    const left = await db.query<{ gmail_id: string; amount: number; merchant: string; category: string; kind: string }>(
      `select gmail_id, amount::float8 as amount, merchant, category, kind from spends where deleted_at is null order by gmail_id`);
    expect(left).toEqual([
      { gmail_id: "d1", amount: 53, merchant: "Blinkit", category: "groceries", kind: "purchase" },
      { gmail_id: "l1", amount: 1760, merchant: "ANTHROPIC", category: "bills", kind: "purchase" },
      { gmail_id: "s1", amount: 180, merchant: "S S Fruits", category: "groceries", kind: "purchase" },
    ]);
    expect(res["gmail.spends.reader"]).toBe(READER_VERSION);
  });
});

// Made-up names, amounts and numbers, in the shapes real alerts use.
describe("when it happened, and money coming in", () => {
  it("reads the payment's date and time from the email", () => {
    expect(statedTime("transaction of INR 53.00 on Dec 06, 2026 at 08:55:17. Info: Blinkit.")).toEqual({ day: "2026-12-06", time: "08:55:17" });
    expect(statedTime("Rs.60.00 has been debited from account **1234 to VPA chai.point@ybl CHAI POINT on 20-11-26.")).toEqual({ day: "2026-11-20", time: null });
    expect(statedTime("You have received ₹54 in your a/c. Transaction Date 03-Nov-26 Sender Name ACME")).toEqual({ day: "2026-11-03", time: null });
    expect(statedTime("Rs 500 spent on card XX12 at SHOP on 01/12/2026 14:32")).toEqual({ day: "2026-12-01", time: "14:32:00" });
    expect(statedTime("Rs 500 spent at SHOP")).toBeNull();
  });

  it("files at the stated time, the stated day, or when the email came", () => {
    const mail = "2026-12-06T04:00:00Z"; // 9:30 in India
    expect(whenPaid({ day: "2026-12-06", time: "08:55:17" }, mail, "Asia/Kolkata")).toEqual({ at: "2026-12-06T03:25:17.000Z", precision: "exact" });
    // Same day, no time: the email's own time is more exact.
    expect(whenPaid({ day: "2026-12-06", time: null }, mail, "Asia/Kolkata")).toEqual({ at: mail, precision: "exact" });
    // Yesterday's payment mailed this morning: that day, no clock time.
    expect(whenPaid({ day: "2026-12-05", time: null }, mail, "Asia/Kolkata")).toEqual({ at: "2026-12-05T06:30:00.000Z", precision: "day" });
    // A date far from the email is a misread (a due date, an old reference).
    expect(whenPaid({ day: "2026-10-01", time: null }, mail, "Asia/Kolkata")).toEqual({ at: mail, precision: "exact" });
    expect(whenPaid(null, mail, "Asia/Kolkata")).toEqual({ at: mail, precision: "exact" });
  });

  it("names who sent money in, and treats the same NEFT mailed twice as one", () => {
    const text = "Hi Asha, You have received ₹1,00,000 via NEFT in your slice bank a/c xx1111! Transaction Date 27-Nov-26 Sender Name ACME TRADERS NEFT Ref No. SBINN52026112712345 Reach out to us";
    expect(parseAlert("Received ₹1,00,000 via NEFT", text)).toMatchObject({ direction: "credit", amount: 100000, merchant: "ACME TRADERS" });
    expect(textRef(text)).not.toBeNull();
    expect(textRef(text)).toBe(textRef(text));
  });

  it("files money in as income, not as an unknown purchase", async () => {
    const db = await createTestDb();
    try {
      const mails: Record<string, { id: string; at: string; from: string; subject: string; text: string }> = {
        a: { id: "a", at: "2026-11-27T08:02:47Z", from: "noreply@slicepay.in", subject: "Received ₹1,00,000 via NEFT", text: "You have received ₹1,00,000 via NEFT in your slice bank a/c xx1111! Transaction Date 27-Nov-26 Sender Name ACME TRADERS NEFT Ref No. SBINN52026112712345 Reach out to us" },
        b: { id: "b", at: "2026-11-27T08:02:48Z", from: "noreply@slicepay.in", subject: "Received ₹1,00,000 via NEFT", text: "You have received ₹1,00,000 via NEFT in your slice bank a/c xx1111! Transaction Date 27-Nov-26 Sender Name ACME TRADERS NEFT Ref No. SBINN52026112712345 Reach out to us" },
      };
      const res: Record<string, string> = {};
      const fake = {
        searchMail: async () => Object.keys(mails), readMail: async (id: string) => mails[id],
        resource: async (k: string) => res[k] ?? (k === "gmail.spends.reader" ? READER_VERSION : null), setResource: async (k: string, v: string) => { res[k] = v; },
      } as unknown as Google;
      const r = await syncGmailSpends(db, fake, null);
      expect(r).toMatchObject({ added: 1, duplicates: 1 });
      const [s] = await db.query<{ kind: string; merchant: string; time_precision: string }>(`select kind, merchant, time_precision from spends where deleted_at is null`);
      expect(s).toMatchObject({ kind: "income", merchant: "ACME TRADERS", time_precision: "exact" });
    } finally { await db.close(); }
  });

  it("keeps emails the code can't read for later instead of sending them to Claude", async () => {
    const db = await createTestDb();
    try {
      const mails = { a: { id: "a", at: "2026-12-01T08:00:00Z", from: "alerts@hdfcbank.net", subject: "Account update", text: "Your a/c has an update of Rs. 999 please see the app" } };
      const fake = {
        searchMail: async () => ["a"], readMail: async () => mails.a,
        resource: async (k: string) => (k === "gmail.spends.reader" ? READER_VERSION : null), setResource: async () => {},
      } as unknown as Google;
      expect(await syncGmailSpends(db, fake, null)).toMatchObject({ added: 0, unread: 1 });
      expect(await db.query(`select gmail_id from spend_unread`)).toEqual([{ gmail_id: "a" }]);
    } finally { await db.close(); }
  });
});
