import { recordUsage } from "./usage.js";
import type { Db } from "../db/db.js";
import type { Google, MailMessage } from "../google/google.js";

/**
 * Spends from bank and card alert emails in Gmail. Code reads the usual alert formats; only an
 * email that looks like a transaction but doesn't match goes to Haiku. Each spend keeps the
 * email's own words in original_text and can be edited or removed (with Undo) in the app.
 */

export const SPEND_CATEGORIES = [
  "food", "groceries", "shopping", "travel", "fuel", "bills", "rent", "health", "entertainment",
  "education", "investments", "people", "transfers", "cash", "other",
] as const;
export type SpendCategory = (typeof SPEND_CATEGORIES)[number];

/** Senders of transaction alerts in India: banks, cards and wallets. */
export const BANK_SENDERS = [
  "hdfcbank.net", "hdfcbank.com", "icicibank.com", "axisbank.com", "axis.bank.in", "sbi.co.in", "sbicard.com",
  "kotak.com", "yesbank.in", "idfcfirstbank.com", "indusind.com", "aubank.in", "federalbank.co.in", "rblbank.com",
  "bankofbaroda.co.in", "pnb.co.in", "canarabank.com", "unionbankofindia.co.in", "sc.com", "hsbc.co.in",
  "americanexpress.co.in", "onecard.app", "getonecard.app", "slicepay.in", "jupiter.money", "fi.money",
  "paytmbank.com", "paytm.com", "phonepe.com", "amazonpay.in", "mobikwik.com", "cred.club",
  // Banks moving to the RBI's .bank.in domains (alerts@hdfcbank.bank.in, ...).
  "bank.in",
];
/** Categories left out of "spent" (money moving between your own accounts or into investments). */
export const NOT_SPENDING: SpendCategory[] = ["transfers", "investments"];
export const GMAIL_QUERY =
  `from:(${BANK_SENDERS.join(" OR ")}) ` +
  `(debited OR credited OR spent OR "transaction" OR UPI OR purchase OR "paid" OR withdrawn) -subject:(statement OR offer OR OTP)`;

export interface ParsedSpend {
  amount: number;
  currency: string;
  direction: "debit" | "credit";
  merchant: string | null;
  account: string | null;
}

const AMOUNT = /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i;
/** SBI-style "debited by 500.0" with no currency sign. */
const AMOUNT_BARE = /\b(?:debited|credited)\s+(?:by|for|with)\s+([\d,]+(?:\.\d{1,2})?)\b/i;
const DEBIT = /\b(debited|spent|paid|purchase|withdrawn|sent|charged|used|using|deducted)\b/i;
const CREDIT = /\b(credited|received|refund(?:ed)?|reversed|deposited)\b/i;
const ACCOUNT = /(?:a\/c|acct|account|ac|card)(?:\s*(?:no\.?|number|ending(?:\s+with)?|ending in))?\s*[:\-]?\s*(?:[x*]+\s*)?([x*]*\d{3,4})\b/i;
/** Subjects that are never a completed transaction. */
const NOT_A_TXN = /\b(otp|one time password|statement|offer|cashback upto|pre-approved|emi offer|payment due|due date|minimum amount due|is due|reminder|collect request|requested money|mandate|e-?mandate)\b/i;
const FAILED = /\b(?:transaction|payment|txn|transfer)\s+(?:has\s+|was\s+|is\s+)?(?:failed|declined|unsuccessful)\b|\bcould not be (?:processed|completed)\b/i;

const NAME = "[A-Za-z0-9&.'*_ -]";
/** Merchant patterns, most specific first. Each is tried on the text from the amount onwards. */
const MERCHANT: RegExp[] = [
  // HDFC UPI: "to VPA swiggy@icici SWIGGY on 02-12-26" (the name after the handle wins)
  new RegExp(`\\bVPA\\s+[a-z0-9._-]+@[a-z0-9.-]+\\s+(${NAME}{2,40}?)(?=\\s+on\\b|[.,;]|$)`, "i"),
  new RegExp(`\\b(?:to|VPA)\\s+(?:VPA\\s+)?([a-z0-9._-]+@[a-z0-9.-]+?)(?=\\s|[,;]|\\.\\s|\\.$|$)`, "i"),
  // ICICI: "debited for Rs 500.00 on 01-Dec-26; SWIGGY credited."
  new RegExp(`;\\s*(${NAME}{2,40}?)\\s+credited\\b`, "i"),
  // Axis: "UPI/P2M/123456/SWIGGY"
  new RegExp(`\\bUPI\\/P2[AM]\\/\\d+\\/(${NAME}{2,40}?)(?=\\/|[,;]|\\.\\s|\\s{2}|\\s+(?:on|not|if)\\b|$)`, "i"),
  // SBI: "trf to SWIGGY Refno 1234"
  new RegExp(`\\btrf to\\s+(${NAME}{2,40}?)(?=\\s+ref|\\s+on\\b|[,;]|\\.\\s|$)`, "i"),
  // ICICI card: "on 01-Dec-26 on AMAZON PAY INDIA."; SBI card: "at AMAZON on 01/12/26"
  new RegExp(`\\bon\\s+\\d{1,2}[-/ ]?[A-Za-z0-9]{2,3}[-/ ,]+\\d{2,4}(?:\\s+(?:at\\s+)?\\d{1,2}:\\d{2}(?::\\d{2})?)?\\s+(?:on|at)\\s+(${NAME}{2,40}?)(?=[,;]|\\.\\s|\\.$|\\s+(?:avl|available|ref|on|via)\\b|$)`, "i"),
  new RegExp(`\\b(?:at|towards|to)\\s+(${NAME}{2,40}?)(?=\\s+(?:on|via|ref|upi|for|from|using|dated|avl|at\\s+\\d)\\b|[,;(]|\\.\\s|\\.$|$)`, "i"),
  new RegExp(`\\binfo[:\\s]+(${NAME}{2,40}?)(?=[,;]|\\.\\s|$)`, "i"),
];
/** Credits: "by NEFT from ACME PVT LTD", "from rahul@okaxis". */
const PAYER = new RegExp(`\\bfrom\\s+(?:VPA\\s+)?(${NAME.replace("[", "[@")}{2,40}?)(?=\\s+(?:on|ref|via)\\b|[,;]|\\.\\s|\\.$|$)`, "i");
const NOT_A_MERCHANT = /^(your|you|a\/?c|ac|acct|account|the|card|bank|rs|inr|₹|\d|x+\d|beneficiary|merchant|upi|vpa)\b/i;

function cleanMerchant(m: string | undefined): string | null {
  if (!m) return null;
  const s = m.replace(/\b(VPA|UPI)\b/gi, "").replace(/\s+/g, " ").replace(/[.\-\s]+$/, "").trim();
  if (s.length < 2 || NOT_A_MERCHANT.test(s) || /^[\d\s,./-]+$/.test(s)) return null;
  return s;
}

/** Read the common Indian alert formats. Returns null when the email doesn't clearly say an amount moved. */
export function parseAlert(subject: string, text: string): ParsedSpend | null {
  const body = `${subject}. ${text}`.replace(/\s+/g, " ");
  if (NOT_A_TXN.test(subject) || FAILED.test(body)) return null;
  const amt = body.match(AMOUNT) ?? body.match(AMOUNT_BARE);
  if (!amt) return null;
  const d = body.search(DEBIT);
  const c = body.search(CREDIT);
  if (d < 0 && c < 0) return null;
  const isCredit = c >= 0 && (d < 0 || c < d);
  const amount = Number(amt[1].replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const rest = body.slice(amt.index ?? 0);
  let merchant: string | null = null;
  for (const re of isCredit ? [PAYER, ...MERCHANT] : MERCHANT) {
    merchant = cleanMerchant((rest.match(re) ?? body.match(re))?.[1]);
    if (merchant) break;
  }
  const acc = body.match(ACCOUNT);
  return {
    amount,
    currency: "INR",
    direction: isCredit ? "credit" : "debit",
    merchant,
    account: acc ? acc[1].replace(/[x*]/gi, "").slice(-4) : null,
  };
}

/** The key a category fix is remembered by: "swiggy@icici" and "SWIGGY" both give "swiggy". */
export function merchantKey(merchant: string | null): string | null {
  if (!merchant) return null;
  const k = merchant.toLowerCase().replace(/@[a-z0-9.-]+$/, "").replace(/[^a-z0-9]+/g, " ").trim();
  return k || null;
}

/**
 * The few words of the email that say what happened, for the "from the email" line in the app.
 * Privacy: never the whole email; long numbers (refs, account and card numbers) are masked.
 */
export function excerpt(subject: string, text: string): string {
  const body = text.replace(/\s+/g, " ");
  const at = Math.max(0, body.search(AMOUNT));
  const from = Math.max(0, body.lastIndexOf(". ", at) + (body.lastIndexOf(". ", at) >= 0 ? 2 : 0));
  const line = body.slice(from, from + 180).replace(/\s\S*$/, "");
  return `${subject}\n${line}`.replace(/\d{6,}/g, "••••").trim();
}

const CATEGORY_WORDS: [SpendCategory, RegExp][] = [
  ["food", /swiggy|zomato|eatsure|domino|pizza|mcdonald|kfc|burger|starbucks|cafe|chai|restaurant|dineout|eatclub|box8|faasos/i],
  ["groceries", /blinkit|zepto|instamart|bigbasket|dmart|jiomart|grofers|more retail|reliance fresh|nature'?s basket|milkbasket|country delight/i],
  ["shopping", /amazon|flipkart|myntra|ajio|nykaa|meesho|tata ?cliq|decathlon|ikea|croma|reliance digital|uniqlo|h&m|zara/i],
  ["travel", /uber|ola|rapido|irctc|makemytrip|goibibo|cleartrip|indigo|air ?india|vistara|akasa|redbus|ixigo|metro|fastag|namma yatri/i],
  ["fuel", /petrol|fuel|hpcl|iocl|bpcl|indian oil|bharat petroleum|shell/i],
  ["bills", /airtel|jio|vodafone|vi\b|bsnl|electricity|bescom|tata power|adani|msedcl|gas|broadband|act fibernet|water bill|recharge|bill ?pay/i],
  ["rent", /\brent\b|nobroker|housing\.com|nestaway/i],
  ["health", /pharm|apollo|1mg|netmeds|medplus|practo|hospital|clinic|diagnostic|lab|cult\.?fit|gym/i],
  ["entertainment", /netflix|spotify|prime video|hotstar|youtube|bookmyshow|pvr|inox|steam|playstation|apple\.com|google play/i],
  ["education", /udemy|coursera|byju|unacademy|school|college|university|course/i],
  ["investments", /zerodha|groww|upstox|kuvera|coin|mutual fund|\bsip\b|nps|ppf|indmoney|smallcase/i],
  ["cash", /\batm\b|cash withdrawal/i],
];

/** Paying a credit card bill: the card spends are already counted, so this is a transfer, not a spend. */
const CARD_BILL = /credit card (?:bill )?payment|payment (?:received |of [^.]{0,30})?(?:towards|for|on|to) (?:your )?(?:\w+ ){0,3}credit card|\bcc ?(?:bill ?)?payment|card payment received|self transfer|to own account/i;

export function guessCategory(merchant: string | null, text: string): SpendCategory {
  const hay = `${merchant ?? ""} ${text}`;
  if (CARD_BILL.test(hay)) return "transfers";
  for (const [c, re] of CATEGORY_WORDS) if (re.test(merchant ?? "") ) return c;
  for (const [c, re] of CATEGORY_WORDS) if (re.test(hay)) return c;
  // A UPI payment to a person's handle (rahul@okaxis): a real spend, shown as "people".
  if (merchant && /@/.test(merchant)) return "people";
  return "other";
}

export function bankFrom(from: string): string | null {
  const m = from.match(/@([a-z0-9.-]+)/i);
  if (!m) return null;
  const host = m[1].toLowerCase();
  const known: [RegExp, string][] = [
    [/hdfc/, "HDFC Bank"], [/icici/, "ICICI Bank"], [/axis/, "Axis Bank"], [/sbicard/, "SBI Card"], [/sbi/, "SBI"],
    [/kotak/, "Kotak"], [/yesbank/, "Yes Bank"], [/idfc/, "IDFC First"], [/indusind/, "IndusInd"], [/aubank/, "AU Bank"],
    [/federal/, "Federal Bank"], [/rbl/, "RBL Bank"], [/sc\.com/, "Standard Chartered"], [/hsbc/, "HSBC"],
    [/americanexpress/, "Amex"], [/onecard/, "OneCard"], [/slice/, "slice"], [/jupiter/, "Jupiter"], [/fi\.money/, "Fi"],
    [/paytm/, "Paytm"], [/phonepe/, "PhonePe"], [/amazonpay/, "Amazon Pay"], [/mobikwik/, "MobiKwik"], [/cred/, "CRED"],
  ];
  return known.find(([re]) => re.test(host))?.[1] ?? host;
}

/** Fallback reader for alert emails the code can't parse (Haiku). */
export interface SpendReader {
  read(mail: { subject: string; text: string }): Promise<ParsedSpend | null>;
}

const LOOKS_LIKE_TXN = /(?:₹|rs\.?|inr)\s*[\d,]+/i;

export interface SyncResult { checked: number; added: number; byAi: number; skipped: number; duplicates: number }

/** Read new alert emails since the last run (first run: last 60 days) and add their spends. */
export async function syncGmailSpends(db: Db, google: Google, reader: SpendReader | null, opts: { max?: number; aiMax?: number } = {}): Promise<SyncResult> {
  const max = opts.max ?? 200;
  let aiLeft = opts.aiMax ?? 20;
  const after = await google.resource("gmail.spends.after");
  const startedAt = Math.floor(Date.now() / 1000);
  const q = `${GMAIL_QUERY} ${after ? `after:${Number(after) - 3600}` : "newer_than:60d"}`;
  const ids = await google.searchMail(q, max);
  const known = new Set(
    ids.length
      ? (await db.query<{ gmail_id: string }>(`select gmail_id from spends where gmail_id = any($1)`, [ids])).map((r) => r.gmail_id)
      : [],
  );
  const res: SyncResult = { checked: 0, added: 0, byAi: 0, skipped: 0, duplicates: 0 };
  const rules = new Map(
    (await db.query<{ merchant_key: string; category: SpendCategory }>(`select merchant_key, category from spend_rules`))
      .map((r) => [r.merchant_key, r.category]),
  );
  for (const id of ids) {
    if (known.has(id)) continue;
    res.checked++;
    let mail: MailMessage;
    try { mail = await google.readMail(id); } catch { res.skipped++; continue; }
    const text = mail.text.slice(0, 1500);
    let parsed = parseAlert(mail.subject, text);
    let by = "code";
    if (!parsed && reader && aiLeft > 0 && LOOKS_LIKE_TXN.test(`${mail.subject} ${text}`)) {
      aiLeft--;
      parsed = await reader.read({ subject: mail.subject, text }).catch(() => null);
      await recordUsage(db, "spend_read", "claude-haiku", { input: 0, output: 0 }, new Date().toISOString().slice(0, 10));
      by = "ai";
    }
    if (!parsed) { res.skipped++; continue; }
    const bank = bankFrom(mail.from);
    // The same payment often mails twice (the bank, and PhonePe or the card app): same amount and
    // direction within 10 minutes from a different sender is one spend.
    const [twin] = await db.query(
      `select id from spends where amount = $1 and direction = $2 and coalesce(bank, '') <> coalesce($3, '')
         and abs(extract(epoch from (spent_at - $4::timestamptz))) < 600 limit 1`,
      [parsed.amount, parsed.direction, bank, mail.at],
    );
    if (twin) { res.duplicates++; continue; }
    const key = merchantKey(parsed.merchant);
    const category = (key && rules.get(key)) || guessCategory(parsed.merchant, text);
    const [row] = await db.query(
      `insert into spends (gmail_id, source, direction, amount, currency, merchant, merchant_key, category, account, bank, spent_at, original_text, parsed_by)
       values ($1, 'gmail', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) on conflict (user_id, gmail_id) do nothing returning id`,
      [id, parsed.direction, parsed.amount, parsed.currency, parsed.merchant, key, category,
       parsed.account, bank, mail.at, excerpt(mail.subject, text), by],
    );
    if (row) { res.added++; if (by === "ai") res.byAi++; }
  }
  await google.setResource("gmail.spends.after", String(startedAt));
  return res;
}

export interface Spend {
  id: string; source: string; direction: "debit" | "credit"; amount: number; currency: string; merchant: string | null;
  category: SpendCategory; account: string | null; bank: string | null; spent_at: string; original_text: string | null;
  parsed_by: string; edited_at: string | null; deleted_at: string | null;
}

const SPEND_COLS = `id, source, direction, amount::float8 as amount, currency, merchant, category, account, bank, spent_at, original_text, parsed_by, edited_at, deleted_at`;

/** A month of spends with totals, in the server's time zone. */
export async function monthSpends(db: Db, month: string, timeZone: string) {
  const spends = await db.query<Spend>(
    `select ${SPEND_COLS} from spends
     where deleted_at is null and to_char(spent_at at time zone $2, 'YYYY-MM') = $1
     order by spent_at desc`,
    [month, timeZone],
  );
  const out = spends.filter((s) => s.direction === "debit" && !NOT_SPENDING.includes(s.category));
  const byCategory = new Map<string, number>();
  for (const s of out) byCategory.set(s.category, (byCategory.get(s.category) ?? 0) + s.amount);
  return {
    month,
    spent: round(out.reduce((a, s) => a + s.amount, 0)),
    received: round(spends.filter((s) => s.direction === "credit").reduce((a, s) => a + s.amount, 0)),
    byCategory: [...byCategory].map(([category, amount]) => ({ category, amount: round(amount) })).sort((a, b) => b.amount - a.amount),
    spends,
  };
}

/** Spent per month for the 6 months up to `month` (oldest first), for the small bar chart. */
export async function monthTotals(db: Db, month: string, timeZone: string, months = 6) {
  const rows = await db.query<{ month: string; spent: number }>(
    `select to_char(spent_at at time zone $2, 'YYYY-MM') as month, sum(amount)::float8 as spent from spends
     where deleted_at is null and direction = 'debit' and category <> all($3)
       and spent_at >= (to_date($1, 'YYYY-MM') - make_interval(months => $4 - 1))::timestamp at time zone $2
       and spent_at < (to_date($1, 'YYYY-MM') + interval '1 month')::timestamp at time zone $2
     group by 1`,
    [month, timeZone, NOT_SPENDING, months],
  );
  const out: { month: string; spent: number }[] = [];
  const [y, m] = month.split("-").map(Number);
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const key = d.toISOString().slice(0, 7);
    out.push({ month: key, spent: round(rows.find((r) => r.month === key)?.spent ?? 0) });
  }
  return out;
}

export async function getSpend(db: Db, id: string): Promise<Spend | null> {
  const [s] = await db.query<Spend>(`select ${SPEND_COLS} from spends where id = $1`, [id]);
  return s ?? null;
}

/**
 * Fix a spend. A new category is remembered for the merchant (unless `justThis`): other spends at
 * the same merchant that were never hand-edited move too, and future ones land there.
 * Returns the spend and how many others moved, so the app can say so (with Undo via another edit).
 */
export async function editSpend(
  db: Db, id: string, p: Partial<Pick<Spend, "amount" | "merchant" | "category" | "direction">> & { justThis?: boolean },
): Promise<{ spend: Spend; alsoMoved: number } | null> {
  return db.transaction(async (tx) => {
    const [s] = await tx.query<Spend & { merchant_key: string | null }>(
      `update spends set amount = coalesce($2, amount), merchant = case when $3::boolean then $4 else merchant end,
         merchant_key = case when $3::boolean then $7 else merchant_key end,
         category = coalesce($5, category), direction = coalesce($6, direction), edited_at = now()
       where id = $1 returning ${SPEND_COLS}, merchant_key`,
      [id, p.amount ?? null, p.merchant !== undefined, p.merchant ?? null, p.category ?? null, p.direction ?? null,
       merchantKey(p.merchant ?? null)],
    );
    if (!s) return null;
    let alsoMoved = 0;
    if (p.category && s.merchant_key && !p.justThis) {
      await tx.query(
        `insert into spend_rules (merchant_key, category) values ($1, $2)
         on conflict (user_id, merchant_key) do update set category = excluded.category, updated_at = now()`,
        [s.merchant_key, p.category],
      );
      alsoMoved = (await tx.query(
        `update spends set category = $2 where merchant_key = $1 and id <> $3 and edited_at is null and category <> $2 returning id`,
        [s.merchant_key, p.category, id],
      )).length;
    }
    const { merchant_key: _k, ...spend } = s;
    return { spend, alsoMoved };
  });
}

export async function setSpendDeleted(db: Db, id: string, deleted: boolean) {
  const [s] = await db.query<Spend>(
    `update spends set deleted_at = ${deleted ? "now()" : "null"} where id = $1 returning ${SPEND_COLS}`, [id],
  );
  return s ?? null;
}

const round = (n: number) => Math.round(n * 100) / 100;
