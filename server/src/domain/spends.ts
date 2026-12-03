import type { Db } from "../db/db.js";
import type { Google, MailMessage } from "../google/google.js";

/**
 * Spends from bank and card alert emails in Gmail. Code reads the usual alert formats; only an
 * email that looks like a transaction but doesn't match goes to Haiku. Each spend keeps the
 * email's own words in original_text and can be edited or removed (with Undo) in the app.
 */

export const SPEND_CATEGORIES = [
  "food", "groceries", "shopping", "travel", "fuel", "bills", "rent", "health", "entertainment",
  "education", "investments", "transfers", "cash", "other",
] as const;
export type SpendCategory = (typeof SPEND_CATEGORIES)[number];

/** Senders of transaction alerts in India: banks, cards and wallets. */
export const BANK_SENDERS = [
  "hdfcbank.net", "hdfcbank.com", "icicibank.com", "axisbank.com", "axis.bank.in", "sbi.co.in", "sbicard.com",
  "kotak.com", "yesbank.in", "idfcfirstbank.com", "indusind.com", "aubank.in", "federalbank.co.in", "rblbank.com",
  "bankofbaroda.co.in", "pnb.co.in", "canarabank.com", "unionbankofindia.co.in", "sc.com", "hsbc.co.in",
  "americanexpress.co.in", "onecard.app", "getonecard.app", "slicepay.in", "jupiter.money", "fi.money",
  "paytmbank.com", "paytm.com", "phonepe.com", "amazonpay.in", "mobikwik.com", "cred.club",
];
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
const DEBIT = /\b(debited|spent|paid|purchase|withdrawn|sent|charged|used)\b/i;
const CREDIT = /\b(credited|received|refund(?:ed)?|reversed|deposited)\b/i;
const ACCOUNT = /(?:a\/c|acct|account|card)(?:\s*(?:no\.?|number|ending(?:\s+with)?|ending in))?\s*[:\-]?\s*(?:[x*]+\s*)?([x*]*\d{4})\b/i;
const MERCHANT = [
  /\b(?:at|to|towards)\s+(?:VPA\s+)?([A-Za-z0-9@&._'\- ]{2,60}?)(?=\s+(?:on|via|ref|upi|for|from|using|dated|at\s+\d)\b|[.,;(]|$)/i,
  /\binfo[:\s]+([A-Za-z0-9@&._'\- ]{2,40})/i,
];

/** Read the common Indian alert formats. Returns null when the email doesn't clearly say an amount moved. */
export function parseAlert(subject: string, text: string): ParsedSpend | null {
  const body = `${subject}. ${text}`.replace(/\s+/g, " ");
  if (/\b(otp|one time password|statement is ready|offer|cashback upto|pre-approved|emi offer)\b/i.test(subject)) return null;
  const amt = body.match(AMOUNT);
  if (!amt) return null;
  const isCredit = CREDIT.test(body) && !(DEBIT.test(body) && body.search(DEBIT) < body.search(CREDIT));
  const isDebit = DEBIT.test(body);
  if (!isCredit && !isDebit) return null;
  const amount = Number(amt[1].replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  let merchant: string | null = null;
  for (const re of MERCHANT) {
    const m = body.slice(body.search(AMOUNT)).match(re) ?? body.match(re);
    if (m) {
      merchant = m[1].replace(/\b(VPA|UPI)\b/gi, "").trim();
      // "to your account" / "to a/c" is not a merchant
      if (/^(your|a\/c|account|ac|the)\b/i.test(merchant) || merchant.length < 2) merchant = null;
      if (merchant) break;
    }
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

export function guessCategory(merchant: string | null, text: string): SpendCategory {
  const hay = `${merchant ?? ""} ${text}`;
  for (const [c, re] of CATEGORY_WORDS) if (re.test(merchant ?? "") ) return c;
  for (const [c, re] of CATEGORY_WORDS) if (re.test(hay)) return c;
  if (/\bupi\b/i.test(hay) && merchant && /@/.test(merchant)) return "transfers";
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

export interface SyncResult { checked: number; added: number; byAi: number; skipped: number }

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
  const res: SyncResult = { checked: 0, added: 0, byAi: 0, skipped: 0 };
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
      by = "ai";
    }
    if (!parsed) { res.skipped++; continue; }
    const original = `${mail.subject}\n${text.slice(0, 400)}`.trim();
    const [row] = await db.query(
      `insert into spends (gmail_id, source, direction, amount, currency, merchant, category, account, bank, spent_at, original_text, parsed_by)
       values ($1, 'gmail', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) on conflict (gmail_id) do nothing returning id`,
      [id, parsed.direction, parsed.amount, parsed.currency, parsed.merchant, guessCategory(parsed.merchant, text),
       parsed.account, bankFrom(mail.from), mail.at, original, by],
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
  const out = spends.filter((s) => s.direction === "debit" && s.category !== "transfers" && s.category !== "investments");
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

export async function getSpend(db: Db, id: string): Promise<Spend | null> {
  const [s] = await db.query<Spend>(`select ${SPEND_COLS} from spends where id = $1`, [id]);
  return s ?? null;
}

export async function editSpend(db: Db, id: string, p: Partial<Pick<Spend, "amount" | "merchant" | "category" | "direction">>) {
  const [s] = await db.query<Spend>(
    `update spends set amount = coalesce($2, amount), merchant = case when $3::boolean then $4 else merchant end,
       category = coalesce($5, category), direction = coalesce($6, direction), edited_at = now()
     where id = $1 returning ${SPEND_COLS}`,
    [id, p.amount ?? null, p.merchant !== undefined, p.merchant ?? null, p.category ?? null, p.direction ?? null],
  );
  return s ?? null;
}

export async function setSpendDeleted(db: Db, id: string, deleted: boolean) {
  const [s] = await db.query<Spend>(
    `update spends set deleted_at = ${deleted ? "now()" : "null"} where id = $1 returning ${SPEND_COLS}`, [id],
  );
  return s ?? null;
}

const round = (n: number) => Math.round(n * 100) / 100;
