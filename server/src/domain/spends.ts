import { createHmac } from "node:crypto";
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
  "education", "home", "personal", "gifts", "investments", "people", "transfers", "cash", "other",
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
/** Categories that count toward the floor (what it costs to exist) unless the person says otherwise. */
export const ESSENTIAL_CATEGORIES: SpendCategory[] = ["groceries", "bills", "rent", "health", "fuel", "education", "home"];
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
  /** The words around the amount: what kind of payment it was is read from these, not from the whole email. */
  context?: string;
  /** When the email says the payment happened: a local date, and the clock time when it gives one. */
  stated?: StatedTime | null;
}

export interface StatedTime { day: string; time: string | null }

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
/** Dates as banks write them: 03-12-26, 03/12/2026, 03-Dec-26, 3 Dec 2026, Dec 03, 2026, 2026-12-03. */
const DATE_FORMS: { re: RegExp; ymd: (m: RegExpMatchArray) => [number, number, number] }[] = [
  { re: /\b(\d{4})-(\d{2})-(\d{2})\b/, ymd: (m) => [+m[1], +m[2], +m[3]] },
  { re: new RegExp(`\\b(\\d{1,2})[-/ ]${MON}[-/ ,]+(\\d{2,4})\\b`, "i"), ymd: (m) => [+m[3], MONTHS[m[2].toLowerCase()], +m[1]] },
  { re: new RegExp(`\\b${MON}\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, "i"), ymd: (m) => [+m[3], MONTHS[m[1].toLowerCase()], +m[2]] },
  { re: /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/, ymd: (m) => [+m[3], +m[2], +m[1]] },
];
const CLOCK = /^[^\d]{0,12}?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?\b/i;

/**
 * The date (and time) a bank email says the payment happened, read near the amount. Banks write
 * day-first dates; a two-digit year is 20xx. Null when it gives none, or only something that isn't a date.
 */
export function statedTime(text: string): StatedTime | null {
  let best: { at: number; day: string; time: string | null } | null = null;
  for (const f of DATE_FORMS) {
    const m = text.match(f.re);
    if (!m || m.index == null) continue;
    let [y, mo, d] = f.ymd(m);
    if (y < 100) y += 2000;
    if (!(y >= 2020 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) continue;
    if (best && best.at <= m.index) continue;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 30).replace(/^\s*(?:at|,)?/i, " ");
    const c = after.match(CLOCK);
    let time: string | null = null;
    if (c) {
      let h = +c[1];
      const ap = c[4]?.toLowerCase();
      if (ap === "pm" && h < 12) h += 12;
      if (ap === "am" && h === 12) h = 0;
      if (h < 24 && +c[2] < 60) time = `${String(h).padStart(2, "0")}:${c[2]}:${c[3] ?? "00"}`;
    }
    best = { at: m.index, day: `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`, time };
  }
  return best ? { day: best.day, time: best.time } : null;
}

/**
 * When to file a bank email's payment: the time the email states when it gives one, the stated day
 * (with no clock time) when it gives only a date that isn't the day the email came, else when the email
 * came. A stated time more than 3 days off the email is a misread and ignored.
 */
export function whenPaid(stated: StatedTime | null | undefined, mailAt: string, timeZone: string): { at: string; precision: "exact" | "day" } {
  const got = { at: mailAt, precision: "exact" as const };
  if (!stated) return got;
  const mail = new Date(mailAt).getTime();
  const near = (iso: string) => { const t = new Date(iso).getTime(); return t <= mail + 10 * 60_000 && mail - t <= 3 * 24 * HOUR; };
  if (stated.time) {
    const at = zonedTime(stated.day, stated.time, timeZone);
    return near(at) ? { at, precision: "exact" } : got;
  }
  const mailDay = new Date(mailAt).toLocaleDateString("en-CA", { timeZone });
  if (stated.day === mailDay) return got;
  const at = zonedTime(stated.day, "12:00:00", timeZone);
  return near(at) ? { at, precision: "day" } : got;
}

const AMOUNT = /(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)/i;
/** SBI-style "debited by 500.0" with no currency sign. */
const AMOUNT_BARE = /\b(?:debited|credited)\s+(?:by|for|with)\s+([\d,]+(?:\.\d{1,2})?)\b/i;
const DEBIT = /\b(debited|spent|paid|purchase|withdrawn|sent|charged|used|using|deducted|(?:transaction|payment) (?:was |is )?successful|was successful|made an? (?:online )?(?:neft |imps |rtgs |upi )?(?:payment|transfer))\b/i;
const CREDIT = /\b(credited|received|refund(?:ed)?|reversed|deposited)\b/i;
const ACCOUNT = /(?:a\/c|acct|account|ac|card)(?:\s*(?:no\.?|number|ending(?:\s+with)?|ending in))?\s*[:\-]?\s*(?:[x*]+\s*)?([x*]*\d{3,4})\b/i;
/** Subjects that are never a completed transaction: OTPs, statements, promos, and pre-debit notices. */
const NOT_A_TXN = /\b(otp|one time password|statement|offer|cashback upto|pre-approved|emi offer|payment due|due date|minimum amount due|is due|reminder|collect request|requested money|mandate|e-?mandate|upcoming payment|pre-?debit|standing instructions?|auto-?pay (?:scheduled|reminder)|interest rate|processing fee|could earn|you could|save up to|\bsaved\b|limit (?:increase|enhancement)|reward points|apply now|eligible)\b/i;
/** Body words that mean the money hasn't moved yet (a pre-debit notice), or that the amount isn't a payment (a promo). */
const NOT_YET = /\b(will be debited|is due on|scheduled (?:to be debited|for)|upcoming (?:payment|debit)|pre-?debit notification|standing instruction\b[^.]{0,80}\bdue)\b/i;
/** An amount that is a limit or balance, not the payment ("Available Credit Limit ... INR 10,53,787.26"). */
const NOT_THE_AMOUNT = /(?:limit|balance|bal\.?|avl\.?|available|outstanding|could earn|saved|save|upto|up to|worth)\W{0,3}(?:\w+\W{1,3}){0,4}$/i;
/** Card spends in another currency with no rupee amount given ("transaction of USD 28.32"). */
const FOREIGN = /\b(?:transaction|purchase|payment|spent)\s+of\s+(USD|EUR|GBP|AED|SGD|CAD|AUD|JPY)\s*([\d,]+(?:\.\d{1,2})?)/i;
/** Rough rupee rates for a foreign card spend, until the statement shows the exact amount. */
const FX: Record<string, number> = { USD: 88, EUR: 102, GBP: 117, AED: 24, SGD: 68, CAD: 63, AUD: 58, JPY: 0.58 };
/** Where an alert's footer starts: names after this are support desks, not merchants. */
const FOOTER = /\b(?:not you\?|need help\??|head to support|best,? team|team slice|digital safety|to talk to us|if this transaction was not|if you did not|for any (?:queries|assistance)|call us|this email was sent|terms and conditions|want to convert)\b/i;
const FAILED = /\b(?:transaction|payment|txn|transfer)\s+(?:has\s+|was\s+|is\s+)?(?:failed|declined|unsuccessful)\b|\bcould not be (?:processed|completed)\b/i;

const NAME = "[A-Za-z0-9&.'*_ -]";
/** Merchant patterns, most specific first. Each is tried on the text from the amount onwards. */
const MERCHANT: RegExp[] = [
  // Scapia / Federal: "Amount ₹180.00 Merchant S S Fruits Not you?"
  new RegExp(`\\bMerchant\\s*[:\\-]?\\s+(?!name\\b)([^,;|]{2,50}?)(?=\\s+(?:not you|need help|want to|date|card|on\\b)|[,;|]|\\.\\s|$)`, "i"),
  // HDFC UPI with a masked handle: "towards VPA ********99-2@ybl (RAJ NANDWANI) on 03-12-26"
  new RegExp(`\\bVPA\\s+\\S+@\\S+\\s+\\(([^()]{2,50}?)\\)`, "i"),
  // slice bank transfer: "Beneficiary Name ACME Beneficiary Acc No."
  new RegExp(`\\bBeneficiary Name\\s+(${NAME}{2,40}?)(?=\\s+Beneficiary\\b|[,;]|\\.\\s|$)`, "i"),
  // slice UPI: "To JAGADISH RRN ..."
  new RegExp(`\\bTo\\s+(${NAME}{2,40}?)\\s+(?:RRN|UTR|Ref)\\b`, "i"),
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
/** slice credits: "Sender Name ACME PVT LTD NEFT Ref No." */
const SENDER_NAME = new RegExp(`\\bSender Name\\s+(${NAME}{2,40}?)(?=\\s+(?:NEFT|IMPS|RTGS|UPI|Ref|RRN|UTR)\\b|[,;]|\\.\\s|$)`, "i");
/** Credits: "by NEFT from ACME PVT LTD", "from rahul@okaxis". */
const PAYER = new RegExp(`\\bfrom\\s+(?:VPA\\s+)?(${NAME.replace("[", "[@")}{2,40}?)(?=\\s+(?:on|ref|via|rrn|utr)\\b|[,;]|\\.\\s|\\.$|$)`, "i");
const NOT_A_MERCHANT = /^(your|you|a\/?c|ac|acct|account|the|card|bank|rs|inr|₹|\d|x+\d|beneficiary|merchant|upi|vpa|support|us|help|customer care)\b|^(?:help|support|care|noreply|no-reply|alerts?)@/i;

function cleanMerchant(m: string | undefined): string | null {
  if (!m) return null;
  const s = m.replace(/\b(VPA|UPI)\b/gi, "").replace(/\s+/g, " ").replace(/[.\-\s]+$/, "").trim();
  if (s.length < 2 || NOT_A_MERCHANT.test(s) || /^[\d\s,./-]+$/.test(s)) return null;
  return s;
}

/** Read the common Indian alert formats. Returns null when the email doesn't clearly say an amount moved. */
export function parseAlert(subject: string, text: string): ParsedSpend | null {
  const full = cleanText(`${subject}. ${text}`);
  if (NOT_A_TXN.test(subject) || FAILED.test(full) || NOT_YET.test(full)) return null;
  // The footer (support desks, safety tips) never holds the payment.
  const f = full.search(FOOTER);
  const body = f > 40 ? full.slice(0, f) : full;
  const amt = pickAmount(body);
  if (!amt) return null;
  // The words around the amount must say money moved; "₹399 saved" or "₹10,000 could earn" don't.
  const near = body.slice(Math.max(0, amt.index - 160), amt.index + 200);
  const d = near.search(DEBIT);
  const c = near.search(CREDIT);
  if (d < 0 && c < 0) return null;
  const isCredit = c >= 0 && (d < 0 || c < d);
  const amount = amt.amount;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const rest = body.slice(amt.index);
  let merchant: string | null = null;
  for (const re of isCredit ? [SENDER_NAME, PAYER, ...MERCHANT] : MERCHANT) {
    merchant = cleanMerchant((rest.match(re) ?? body.match(re))?.[1]);
    if (merchant) break;
  }
  const acc = body.match(ACCOUNT);
  return {
    stated: statedTime(body.slice(Math.max(0, amt.index - 200), amt.index + 400)),
    context: body.slice(Math.max(0, amt.index - 200), amt.index + 220),
    amount,
    currency: "INR",
    direction: isCredit ? "credit" : "debit",
    merchant,
    account: acc ? acc[1].replace(/[x*]/gi, "").slice(-4) : null,
  };
}

/** Same clean-up as the Gmail reader, for text that skipped it (tests, old excerpts). */
export function cleanText(t: string): string {
  return t
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&(?:zwnj|zwj);/gi, "").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&#39;|&apos;/gi, "'")
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "")
    .replace(/\s+/g, " ");
}

/**
 * The payment's amount: the first rupee amount that isn't a limit or balance. A card spend in dollars
 * with no rupee amount is converted at a rough rate.
 */
function pickAmount(body: string): { amount: number; index: number } | null {
  const fx = body.match(FOREIGN);
  for (const m of body.matchAll(new RegExp(AMOUNT.source, "gi"))) {
    const before = body.slice(Math.max(0, (m.index ?? 0) - 40), m.index);
    if (NOT_THE_AMOUNT.test(before)) continue;
    // "USD 5.90 | ₹ 548.75": the rupee amount right next to the dollar one is the one to keep.
    if (fx && (m.index ?? 0) > (fx.index ?? 0) + 120) break;
    return { amount: Number(m[1].replace(/,/g, "")), index: m.index ?? 0 };
  }
  if (fx) {
    const rate = FX[fx[1].toUpperCase()];
    if (rate) return { amount: Math.round(Number(fx[2].replace(/,/g, "")) * rate * 100) / 100, index: fx.index ?? 0 };
  }
  const bare = body.match(AMOUNT_BARE);
  return bare ? { amount: Number(bare[1].replace(/,/g, "")), index: bare.index ?? 0 } : null;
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
  ["bills", /anthropic|claude\.ai|openai|chatgpt|elevenlabs|github|vercel|railway san|digitalocean|notion|figma|google (?:one|cloud|workspace)|icloud|\baws\b/i],
  ["travel", /make ?my ?trip|\bmmt\b|passenger railway|irctc/i],
  ["food", /sweets|misth?an|mishtan|namkeen|chaat|coffee|juice|ice ?cream|bakery|bakers|dhaba|bhojnalaya|canteen|tiffin|swiggy|zomato|eatsure|domino|pizza|mcdonald|kfc|burger|starbucks|cafe|chai|restaurant|dineout|eatclub|box8|faasos/i],
  ["groceries", /blinkit|blink commerce|zepto|fruit|vegetable|sabzi|kirana|dairy|fresh ?mart|provision|general store|supermarket|instamart|bigbasket|dmart|jiomart|grofers|more retail|reliance fresh|nature'?s basket|milkbasket|country delight/i],
  ["shopping", /amazon|flipkart|myntra|ajio|nykaa|meesho|tata ?cliq|decathlon|ikea|croma|reliance digital|uniqlo|h&m|zara/i],
  ["travel", /uber|ola|rapido|irctc|makemytrip|goibibo|cleartrip|indigo|air ?india|vistara|akasa|redbus|ixigo|metro|fastag|namma yatri/i],
  ["fuel", /petrol|filling station|fuel station|hpcl|iocl|bpcl|indian oil|bharat petroleum|shell/i],
  ["bills", /airtel|jio|vodafone|vi\b|bsnl|electricity|bescom|tata power|adani|msedcl|gas|broadband|act fibernet|water bill|recharge|bill ?pay/i],
  ["rent", /\brent\b|nobroker|housing\.com|nestaway/i],
  ["health", /medical|chemist|medicos|pharm|apollo|1mg|netmeds|medplus|practo|hospital|clinic|diagnostic|lab|cult\.?fit|gym/i],
  ["entertainment", /netflix|spotify|prime video|hotstar|youtube|bookmyshow|pvr|inox|steam|playstation|apple\.com|google play/i],
  ["education", /udemy|coursera|byju|unacademy|school|college|university|course/i],
  ["investments", /zerodha|groww|upstox|kuvera|coin|mutual fund|\bsip\b|nps|ppf|indmoney|smallcase/i],
  ["home", /urban ?company|urbanclap|pepperfry|home ?centre|hardware|plumber|electrician|maid|cook salary|society maintenance|maintenance charges/i],
  ["personal", /salon|barber|spa\b|lakme|naturals|grooming|laundry|dry ?clean/i],
  ["gifts", /\bfnp\b|ferns ?n ?petals|igp\.com|archies|gift/i],
  ["cash", /\batm\b|cash withdrawal/i],
];

/** Paying a credit card bill: the card spends are already counted, so this is a transfer, not a spend. */
const CARD_BILL = /^slice$|small finance bank|card ?bill|repayment|@slc\b|cred club|credit card (?:bill )?payment|payment (?:received |of [^.]{0,30})?(?:towards|for|on|to) (?:your )?(?:\w+ ){0,3}credit card|\bcc ?(?:bill ?)?payment|card payment received|self transfer|to own account/i;

export function guessCategory(merchant: string | null, text: string): SpendCategory {
  const hay = `${merchant ?? ""} ${text}`;
  // Paying slice (or another card) from its own app is the card bill.
  if (CARD_BILL.test(hay) || /^(?:slice|cred|onecard)$/i.test(merchant ?? "")) return "transfers";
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

// ---------- UPI reference numbers ----------

const REF_NAMED = /(?:UPI\s*(?:Ref(?:erence)?\.?\s*(?:No\.?|number)?|txn\s*(?:id|no\.?)|transaction\s+(?:reference\s+)?(?:number|id))|Ref\.?\s*(?:No\.?|number)?|Refno|RRN|UTR(?:\s*No\.?)?)\s*(?:is\s*)?[:#.\-]?\s*(\d{12})\b/i;
const REF_UPI_SLASH = /\bUPI[/:](?:P2[AM]\/)?(\d{12})\b/i;

/**
 * The 12-digit UPI reference (RRN/UTR) in an alert. The payer's bank and the UPI app quote the same
 * number for one payment, so it is the surest way to tell "same payment, two emails" apart from
 * "two payments of the same amount".
 */
export function upiRef(text: string): string | null {
  const t = text.replace(/\s+/g, " ");
  const m = t.match(REF_NAMED) ?? t.match(REF_UPI_SLASH);
  if (m) return m[1];
  if (/\bUPI\b/i.test(t)) {
    const all = [...new Set(t.match(/(?<![\d*xX])\d{12}(?!\d)/g) ?? [])];
    if (all.length === 1) return all[0];
  }
  return null;
}

/** Keyed hash of a reference: equal refs match, the number itself is never stored. */
export function refHash(ref: string, userId: string, key: string): string {
  return createHmac("sha256", key).update(`${userId}:${ref}`).digest("hex").slice(0, 32);
}

// ---------- the matcher ----------

/** One report of a payment: a chat message, the + button, or an alert email. */
export interface Evidence {
  source: "chat" | "app" | "gmail";
  amount: number;
  direction: "debit" | "credit";
  at: string;
  precision: "exact" | "day";
  refHash?: string | null;
  account?: string | null;
  merchant?: string | null;
  sender?: string | null;
  gmailId?: string | null;
  excerpt?: string | null;
  parsedBy?: string | null;
  captureId?: string | null;
  /** When the bank email arrived (kept on the evidence; `at` is when the payment happened). */
  mailAt?: string | null;
}

interface Candidate {
  id: string; amount: number; direction: string; spent_at: string; time_precision: string; account: string | null;
  merchant_key: string | null; status: string; deleted_at: string | null; sources: string[]; senders: (string | null)[];
  refs: (string | null)[];
}

export type MatchResult =
  | { kind: "exact_ref"; spendId: string }
  | { kind: "scored"; spendId: string; score: number }
  | { kind: "ambiguous"; spendId: string }
  | { kind: "none" };

const HOUR = 3600_000;

function scoreCandidate(ev: Evidence, c: Candidate): number | null {
  if (c.direction !== ev.direction) return null;
  const evKey = merchantKey(ev.merchant ?? null);
  const dt = Math.abs(new Date(c.spent_at).getTime() - new Date(ev.at).getTime());
  const dayish = ev.precision === "day" || c.time_precision === "day";
  const myRef = ev.refHash ?? null;
  // Two different UPI references are two different payments, whatever else matches.
  if (myRef && c.refs.some((r) => r && r !== myRef)) return null;
  const emails = ev.source === "gmail" && c.sources.every((s) => s === "gmail");
  if (emails) {
    // Bank and app both mailing the same payment: different senders, minutes apart, same amount.
    if (c.senders.includes(ev.sender ?? null)) return null;
    if (dt > 10 * 60_000 || c.amount !== ev.amount) return null;
    return 6;
  }
  // Chat against chat is never merged on its own: two ₹100 chais can be real. The caller may ask.
  if (ev.source !== "gmail" && c.sources.every((s) => s !== "gmail")) return null;
  if (dt > (dayish ? 36 * HOUR : 3 * HOUR)) return null;
  let score = 0;
  const diff = Math.abs(c.amount - ev.amount) / Math.max(c.amount, ev.amount, 1);
  if (c.amount === ev.amount) score += 3;
  else if (Math.abs(c.amount - ev.amount) <= 1 || diff <= 0.02) score += 2;
  else if (diff <= 0.1) score += 1;
  else return null;
  if (dt <= 10 * 60_000) score += 3;
  else if (dt <= 12 * HOUR) score += 1;
  if (ev.account && c.account) score += ev.account === c.account ? 1 : -2;
  if (evKey && c.merchant_key && !isVague(evKey) && !isVague(c.merchant_key)) {
    if (sameMerchant(evKey, c.merchant_key)) score += 2;
    else score -= 1;
  }
  return score;
}

/** "nearby vendor", "a shop": said in chat when the name doesn't matter. Neither a match nor a mismatch. */
const VAGUE = /^(?:(?:a|the|some|nearby|local|street|roadside|corner)\s+)*(?:vendor|shop|store|stall|market|someone|guy|person|place|seller|thela|sabzi ?wala|wala|kirana|cart)s?$/i;
export const isVague = (key: string) => VAGUE.test(key.trim());
const sameMerchant = (a: string, b: string) => a === b || a.includes(b) || b.includes(a);

/** Find the spend this report is about, if it is already known. */
export async function findMatch(db: Db, ev: Evidence): Promise<MatchResult> {
  if (ev.refHash) {
    const [hit] = await db.query<{ spend_id: string }>(
      `select spend_id from spend_evidence where ref_hash = $1 and direction = $2 limit 1`, [ev.refHash, ev.direction],
    );
    if (hit) return { kind: "exact_ref", spendId: hit.spend_id };
  }
  const cands = await db.query<Candidate>(
    `select s.id, s.amount::float8 as amount, s.direction, s.spent_at, s.time_precision, s.account, s.merchant_key, s.status, s.deleted_at,
            coalesce(array_agg(e.source) filter (where e.id is not null), array[s.source]) as sources,
            coalesce(array_agg(e.sender) filter (where e.id is not null), array[s.bank]) as senders,
            coalesce(array_agg(e.ref_hash) filter (where e.id is not null), array[]::text[]) as refs
     from spends s left join spend_evidence e on e.spend_id = s.id
     where s.direction = $1 and s.status <> 'void' and s.duplicate_of is null
       and s.spent_at between $2::timestamptz - interval '36 hours' and $2::timestamptz + interval '36 hours'
       and s.amount between $3 * 0.9 - 1 and $3 * 1.1 + 1
     group by s.id limit 30`,
    [ev.direction, ev.at, ev.amount],
  );
  const scored = cands
    .map((c) => ({ c, s: scoreCandidate(ev, { ...c, sources: (c.sources ?? []).map(String) }) }))
    .filter((x): x is { c: Candidate; s: number } => x.s != null && x.s >= 4)
    .sort((a, b) => b.s - a.s);
  if (!scored.length) return { kind: "none" };
  // Chat said "today" and the bank says when, but nothing else ties them (no shop name in common): ask, don't merge.
  const top = scored[0].c;
  const dayOnly = ev.precision === "day" || top.time_precision === "day";
  const evKey = merchantKey(ev.merchant ?? null);
  const crossSource = (ev.source === "gmail") !== (top.sources ?? []).map(String).some((x) => x === "gmail");
  if (dayOnly && crossSource && !(evKey && top.merchant_key && !isVague(evKey) && sameMerchant(evKey, top.merchant_key))) {
    return { kind: "ambiguous", spendId: top.id };
  }
  // A deleted spend still absorbs its own late email, so a removed duplicate doesn't come back.
  if (scored.length > 1 && scored[1].s === scored[0].s) return { kind: "ambiguous", spendId: scored[0].c.id };
  return { kind: "scored", spendId: scored[0].c.id, score: scored[0].s };
}

async function addEvidence(db: Db, spendId: string, ev: Evidence, match: string) {
  await db.query(
    `insert into spend_evidence (spend_id, source, gmail_id, sender, at, amount, direction, ref_hash, account, merchant_raw, excerpt, parsed_by, match, capture_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [spendId, ev.source, ev.gmailId ?? null, ev.sender ?? null, ev.mailAt ?? ev.at, ev.amount, ev.direction, ev.refHash ?? null,
     ev.account ?? null, ev.merchant ?? null, ev.excerpt ?? null, ev.parsedBy ?? null, match, ev.captureId ?? null],
  );
}

/** A bank email joining a spend the person told Magnus about: the bank wins on amount, time and account. */
async function applyBankFacts(db: Db, spendId: string, ev: Evidence, bank: string | null) {
  await db.query(
    `update spends set amount = $2, spent_at = $3, time_precision = 'exact', account = coalesce($4, account), bank = coalesce($5, bank),
       merchant_raw = coalesce(merchant_raw, $6), merchant = coalesce(merchant, $6), merchant_key = coalesce(merchant_key, $7),
       gmail_id = coalesce(gmail_id, $8), my_share = case when my_share is not null and my_share > $2 then $2 else my_share end
     where id = $1 and source <> 'gmail'`,
    [spendId, ev.amount, ev.at, ev.account ?? null, bank, ev.merchant ?? null, merchantKey(ev.merchant ?? null), ev.gmailId ?? null],
  );
}

// ---------- Gmail sync ----------

export interface SyncResult {
  checked: number; added: number; byAi: number; skipped: number; duplicates: number; merged: number; refunds: number;
  /** Emails that look like a payment but the code couldn't read: kept for "Let Claude read these". */
  unread?: number;
  /** Spends this run added (for big-spend alerts). */
  newIds?: string[];
  /** When the reader was improved, spends already filed were read again first. */
  reread?: RereadResult;
}

const REFUND_WORDS = /\b(refund(?:ed)?|reversal|reversed|returned|chargeback)\b/i;
const REVERSED = /\b(reversed|reversal|failed transaction|amount (?:has been )?credited back)\b/i;
const CASH_OUT = /\batm\b|cash withdrawal|withdrawn at/i;
const WALLET_LOAD = /\b(added to (?:your )?(?:wallet|amazon pay balance|paytm wallet)|wallet (?:top.?up|load(?:ed)?)|money added)\b/i;

export interface SyncProgress { phase: "searching" | "reading" | "filing"; total: number; done: number }
export interface SyncOptions {
  max?: number; aiMax?: number; userId?: string; refKey?: string;
  /** Called as emails are read and filed, for "Read 40 of 120". */
  onProgress?: (p: SyncProgress) => void;
}

/** Run fn over items, at most `limit` at a time. */
async function pool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

/**
 * Read new alert emails since the last run (first run: last 60 days) and file them as spends or as evidence of known ones.
 * Gmail reads run 8 at a time and AI reads 4 at a time (code reads the common formats first, AI only what code can't);
 * filing is one by one, oldest first, so a refund meets the purchase it refunds.
 */
export async function syncGmailSpends(db: Db, google: Google, reader: SpendReader | null, opts: SyncOptions = {}): Promise<SyncResult> {
  const max = opts.max ?? 200;
  let aiLeft = opts.aiMax ?? 20;
  const progress = opts.onProgress ?? (() => {});
  progress({ phase: "searching", total: 0, done: 0 });
  // A better reader re-reads what the old one filed, once.
  const reread = (await google.resource("gmail.spends.reader")) !== READER_VERSION
    ? await rereadGmailSpends(db, google, { userId: opts.userId, refKey: opts.refKey, onProgress: opts.onProgress })
    : undefined;
  const after = await google.resource("gmail.spends.after");
  const startedAt = Math.floor(Date.now() / 1000);
  const q = `${GMAIL_QUERY} ${after ? `after:${Number(after) - 3600}` : "newer_than:60d"}`;
  const ids = await google.searchMail(q, max);
  const known = new Set(
    ids.length
      ? (await db.query<{ gmail_id: string }>(
          `select gmail_id from spend_evidence where gmail_id = any($1) union select gmail_id from spends where gmail_id = any($1)`, [ids],
        )).map((r) => r.gmail_id)
      : [],
  );
  const userId = opts.userId ?? (await db.query<{ id: string | null }>(`select lifeos_uid()::text as id`))[0]?.id ?? "owner";
  const refKey = opts.refKey ?? process.env.LIFEOS_TOKEN_KEY ?? "lifeos-spend-refs";
  const res: SyncResult = { checked: 0, added: 0, byAi: 0, skipped: 0, duplicates: 0, merged: 0, refunds: 0, ...(reread ? { reread } : {}) };
  const rules = await spendRules(db);
  const [me] = await db.query<{ name: string | null; time_zone: string | null }>(`select name, time_zone from users where id = lifeos_uid()`).catch(() => []);
  const ownName = me?.name ?? null;
  const tz = me?.time_zone || "Asia/Kolkata";
  res.newIds = [];
  const fresh = ids.filter((id) => !known.has(id));
  res.checked = fresh.length;
  let read = 0;
  progress({ phase: "reading", total: fresh.length, done: 0 });
  const got = await pool(fresh, 8, async (id) => {
    try { return await google.readMail(id); }
    catch { res.skipped++; return null; }
    finally { progress({ phase: "reading", total: fresh.length, done: ++read }); }
  });
  const mails = got.filter((m): m is MailMessage => !!m).sort((a, b) => a.at.localeCompare(b.at));
  // Code first; the AI only for what still looks like a payment, a few at a time.
  const parsed = mails.map((mail) => {
    const text = mail.text.slice(0, 1500);
    return { mail, text, alert: parseAlert(mail.subject, text) as ParsedSpend | null, by: "code" };
  });
  const unreadable = parsed.filter((p) => !p.alert && LOOKS_LIKE_TXN.test(`${p.mail.subject} ${p.text}`));
  // No reader (the hourly job, and Check Gmail): nothing goes to Claude. Keep them for the button instead.
  if (!reader) {
    for (const p of unreadable) {
      await db.query(
        `insert into spend_unread (gmail_id, subject, sender, at) values ($1, $2, $3, $4) on conflict do nothing`,
        [p.mail.id, p.mail.subject.slice(0, 300), bankFrom(p.mail.from), p.mail.at],
      ).catch(() => {});
    }
    res.unread = unreadable.length;
  }
  const forAi = unreadable.filter(() => !!reader).slice(0, Math.max(0, aiLeft));
  aiLeft -= forAi.length;
  await pool(forAi, 4, async (p) => {
    p.alert = await reader!.read({ subject: p.mail.subject, text: p.text }).catch(() => null);
    p.by = "ai";
    await recordUsage(db, "spend_read", "claude-haiku", { input: 0, output: 0 }, new Date().toISOString().slice(0, 10)).catch(() => {});
  });
  let filed = 0;
  for (const { mail, text, alert, by } of parsed) {
    progress({ phase: "filing", total: parsed.length, done: filed++ });
    if (!alert) { res.skipped++; continue; }
    const bank = bankFrom(mail.from);
    const context = `${mail.subject} ${alert.context ?? cleanText(text).slice(0, 400)}`;
    const whole = cleanText(`${mail.subject} ${mail.text}`);
    const cut = whole.search(FOOTER);
    const ref = upiRef(whole) ?? textRef(cut > 40 ? whole.slice(0, cut) : whole);
    const when = whenPaid(alert.stated, mail.at, tz);
    const ev: Evidence = {
      source: "gmail", amount: alert.amount, direction: alert.direction, at: when.at, precision: when.precision,
      refHash: ref ? refHash(ref, userId, refKey) : null, account: alert.account, merchant: alert.merchant,
      sender: bank, gmailId: mail.id, excerpt: excerpt(mail.subject, text), parsedBy: by, mailAt: mail.at,
    };
    let outcome: Awaited<ReturnType<typeof fileEmail>>["outcome"] | null;
    // One bad email (or the hourly run filing the same one a moment earlier) doesn't stop the rest.
    try {
      const r = await db.transaction(async (tx) => fileEmail(tx, ev, context, bank, rules, ownName));
      outcome = r.outcome;
      if (r.outcome === "added" && r.id) res.newIds.push(r.id);
    } catch { outcome = null; res.skipped++; }
    if (outcome === "added") { res.added++; if (by === "ai") res.byAi++; }
    else if (outcome === "duplicate") res.duplicates++;
    else if (outcome === "merged") res.merged++;
    else if (outcome === "refund") { res.added++; res.refunds++; }
  }
  progress({ phase: "filing", total: parsed.length, done: parsed.length });
  await google.setResource("gmail.spends.after", String(startedAt));
  await google.markGmailRead?.().catch(() => {});
  return res;
}

/**
 * One bank email the code couldn't read, read now by the AI reader (on tap, from Sort unknowns) and
 * filed like any other. It comes off the unread list whatever the answer.
 */
export async function fileUnreadEmail(db: Db, google: Google, reader: SpendReader, gmailId: string): Promise<"added" | "duplicate" | "merged" | "refund" | "skipped"> {
  try {
    const mail = await google.readMail(gmailId);
    const text = mail.text.slice(0, 1500);
    const alert = await reader.read({ subject: mail.subject, text });
    if (!alert) return "skipped";
    const [me] = await db.query<{ id: string; name: string | null; time_zone: string | null }>(`select id, name, time_zone from users where id = lifeos_uid()`).catch(() => []);
    const bank = bankFrom(mail.from);
    const whole = cleanText(`${mail.subject} ${mail.text}`);
    const cut = whole.search(FOOTER);
    const ref = upiRef(whole) ?? textRef(cut > 40 ? whole.slice(0, cut) : whole);
    const when = whenPaid(alert.stated ?? statedTime(cleanText(text)), mail.at, me?.time_zone || "Asia/Kolkata");
    const ev: Evidence = {
      source: "gmail", amount: alert.amount, direction: alert.direction, at: when.at, precision: when.precision,
      refHash: ref ? refHash(ref, me?.id ?? "owner", process.env.LIFEOS_TOKEN_KEY ?? "lifeos-spend-refs") : null,
      account: alert.account, merchant: alert.merchant, sender: bank, gmailId: mail.id, excerpt: excerpt(mail.subject, text),
      parsedBy: "ai", mailAt: mail.at,
    };
    const rules = await spendRules(db);
    const r = await db.transaction((tx) => fileEmail(tx, ev, `${mail.subject} ${cleanText(text).slice(0, 400)}`, bank, rules, me?.name ?? null));
    return r.outcome;
  } finally {
    await db.query(`delete from spend_unread where gmail_id = $1`, [gmailId]);
  }
}

/**
 * The same alert sent twice (ICICI does) has the same words, down to the second or the reference number.
 * Only used when the words carry such a time or number: two ₹60 payments at one shop on one day can be real.
 */
export function textRef(words: string): string | null {
  const t = cleanText(words).toLowerCase().trim();
  // A time to the second, or a long reference (UPI RRN, or a NEFT UTR like "SBINN52026112712345").
  if (!/\b\d{1,2}:\d{2}:\d{2}\b|\b[a-z0-9]*\d{8,}[a-z0-9]*\b/i.test(t)) return null;
  return `txt:${createHmac("sha256", "lifeos-text").update(t).digest("hex").slice(0, 24)}`;
}

/** Paying yourself (another of your accounts): "towards MR SAKSHAM GOYAL". */
export function isOwnName(merchant: string | null, ownName: string | null): boolean {
  if (!merchant || !ownName) return false;
  const words = (x: string) => x.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter((w) => w.length > 1 && !["mr", "ms", "mrs", "dr"].includes(w));
  const mine = words(ownName);
  const theirs = new Set(words(merchant));
  return mine.length > 0 && mine.every((w) => theirs.has(w)) && theirs.size <= mine.length + 1;
}

async function fileEmail(
  db: Db, ev: Evidence, text: string, bank: string | null, rules: Map<string, SpendRule>, ownName: string | null = null,
): Promise<{ outcome: "added" | "duplicate" | "merged" | "refund"; id: string }> {
  const match = await findMatch(db, ev);
  if (match.kind === "exact_ref" || match.kind === "scored") {
    const [s] = await db.query<{ source: string }>(`select source from spends where id = $1`, [match.spendId]);
    await addEvidence(db, match.spendId, ev, match.kind);
    if (s && s.source !== "gmail") { await applyBankFacts(db, match.spendId, ev, bank); return { outcome: "merged", id: match.spendId }; }
    return { outcome: "duplicate", id: match.spendId };
  }
  const key = merchantKey(ev.merchant ?? null);
  const rule = key ? rules.get(key) : undefined;
  let category: SpendCategory = rule?.category ?? (isOwnName(ev.merchant ?? null, ownName) ? "transfers" : guessCategory(ev.merchant ?? null, text));
  let kind = "purchase";
  let refundOf: string | null = null;
  let status = match.kind === "ambiguous" ? "possible_duplicate" : "confirmed";
  if (ev.direction === "credit" && REFUND_WORDS.test(text)) {
    const orig = await findRefunded(db, ev, key);
    if (orig) {
      refundOf = orig.id;
      category = orig.category;
      kind = "refund";
      // Same amount reversed within a week: the payment never really happened. Both drop out.
      if (REVERSED.test(text) && orig.amount === ev.amount && Math.abs(new Date(orig.spent_at).getTime() - new Date(ev.at).getTime()) < 7 * 24 * HOUR) {
        kind = "reversal";
        status = "void";
        await db.query(`update spends set status = 'void' where id = $1`, [orig.id]);
      }
    }
  } else if (ev.direction === "debit" && CASH_OUT.test(text)) {
    kind = "cash_withdrawal";
    category = "cash";
  } else if (ev.direction === "debit" && WALLET_LOAD.test(text)) {
    kind = "wallet_load";
    category = "transfers";
  } else if (category === "transfers") {
    kind = "transfer";
  }
  if (ev.direction === "credit" && kind === "purchase") kind = "income";
  const [row] = await db.query<{ id: string }>(
    `insert into spends (gmail_id, source, direction, amount, currency, merchant, merchant_raw, merchant_key, category, account, bank,
       spent_at, original_text, parsed_by, kind, refund_of, status, duplicate_of, essential, reason, reason_by, time_precision)
     values ($1, 'gmail', $2, $3, 'INR', $4, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
     returning id`,
    [ev.gmailId, ev.direction, ev.amount, ev.merchant ?? null, key, category, ev.account ?? null, bank, ev.at, ev.excerpt ?? null,
     ev.parsedBy ?? "code", kind, refundOf, status, match.kind === "ambiguous" ? match.spendId : null, rule?.essential ?? null,
     rule?.reason ?? null, rule?.reason ? "magnus" : null, ev.precision],
  );
  await addEvidence(db, row.id, ev, "new");
  return { outcome: kind === "refund" || kind === "reversal" ? "refund" : "added", id: row.id };
}

/** Bump when the email reader changes in a way that should re-read spends already filed from Gmail. */
export const READER_VERSION = "2026-12-20";

export interface RereadResult { checked: number; fixed: number; removed: number; duplicates: number; unchanged: number; asked?: number }

/**
 * Read again every spend that came from Gmail with the current reader, and correct what it got wrong:
 * promos and pre-debit notices are removed, amounts, shops, categories and kinds are corrected, and the
 * same alert sent twice keeps one spend. Spends you edited keep your changes (only removal and duplicates
 * apply to them). Removed rows stay in the database with deleted_at, so they can be brought back.
 */
export async function rereadGmailSpends(db: Db, google: Google, opts: { userId?: string; refKey?: string; onProgress?: (p: SyncProgress) => void } = {}): Promise<RereadResult> {
  const progress = opts.onProgress ?? (() => {});
  const userId = opts.userId ?? (await db.query<{ id: string | null }>(`select lifeos_uid()::text as id`))[0]?.id ?? "owner";
  const refKey = opts.refKey ?? process.env.LIFEOS_TOKEN_KEY ?? "lifeos-spend-refs";
  const rules = await spendRules(db);
  const [me] = await db.query<{ name: string | null }>(`select name from users where id = lifeos_uid()`).catch(() => []);
  const ownName = me?.name ?? null;
  const tz = (await db.query<{ time_zone: string | null }>(`select time_zone from users where id = lifeos_uid()`).catch(() => []))[0]?.time_zone || "Asia/Kolkata";
  const rows = await db.query<{ id: string; evidence_id: string; gmail_id: string; edited_at: string | null; kind: string; category: SpendCategory; amount: number; merchant: string | null; spent_at: string; time_precision: string }>(
    `select s.id, e.id as evidence_id, e.gmail_id, s.edited_at, s.kind, s.category, s.amount::float8 as amount, s.merchant, s.spent_at, s.time_precision
     from spends s join spend_evidence e on e.spend_id = s.id and e.source = 'gmail' and e.gmail_id is not null
     where s.deleted_at is null and s.source = 'gmail' order by s.spent_at, e.gmail_id`,
  );
  const res: RereadResult = { checked: rows.length, fixed: 0, removed: 0, duplicates: 0, unchanged: 0 };
  let read = 0;
  progress({ phase: "reading", total: rows.length, done: 0 });
  const mails = await pool(rows, 8, async (r) => {
    try { return await google.readMail(r.gmail_id); } catch { return null; } finally { progress({ phase: "reading", total: rows.length, done: ++read }); }
  });
  const byRef = new Map<string, string>();
  for (let i = 0; i < rows.length; i++) {
    progress({ phase: "filing", total: rows.length, done: i });
    const r = rows[i];
    const mail = mails[i];
    if (!mail) { res.unchanged++; continue; }
    const alert = parseAlert(mail.subject, mail.text);
    if (!alert) {
      // Not a payment after all (a promo, or a notice of a debit still to come).
      await db.query(`update spends set deleted_at = now(), notes = coalesce(notes, 'Removed by Magnus: this email was not a payment.') where id = $1`, [r.id]);
      res.removed++;
      continue;
    }
    const whole = cleanText(`${mail.subject} ${mail.text}`);
    const cut = whole.search(FOOTER);
    const ref = upiRef(whole) ?? textRef(cut > 40 ? whole.slice(0, cut) : whole);
    const hash = ref ? refHash(ref, userId, refKey) : null;
    if (hash) {
      const first = byRef.get(`${alert.direction}:${hash}`);
      if (first && first !== r.id) {
        // The same alert twice: one spend, both emails as its evidence.
        await db.query(`update spend_evidence set spend_id = $2, match = 'exact_ref', ref_hash = $3 where spend_id = $1 and source = 'gmail'`, [r.id, first, hash]);
        await db.query(`update spends set deleted_at = now(), gmail_id = null, notes = coalesce(notes, 'Removed by Magnus: the same bank email arrived twice.') where id = $1`, [r.id]);
        res.duplicates++;
        continue;
      }
      byRef.set(`${alert.direction}:${hash}`, r.id);
    }
    const context = `${mail.subject} ${alert.context ?? ""}`;
    const key = merchantKey(alert.merchant);
    const rule = key ? rules.get(key) : undefined;
    let category: SpendCategory = rule?.category ?? (isOwnName(alert.merchant, ownName) ? "transfers" : guessCategory(alert.merchant, context));
    let kind = r.kind;
    if (kind !== "refund" && kind !== "reversal") {
      kind = "purchase";
      if (alert.direction === "debit" && CASH_OUT.test(context)) { kind = "cash_withdrawal"; category = "cash"; }
      else if (alert.direction === "debit" && WALLET_LOAD.test(context)) { kind = "wallet_load"; category = "transfers"; }
      else if (category === "transfers") kind = "transfer";
      if (alert.direction === "credit" && kind === "purchase") kind = "income";
    } else category = r.category;
    // When it happened, as the email says (only for spends you haven't re-dated yourself).
    const when = whenPaid(alert.stated, mail.at, tz);
    const moved = new Date(when.at).getTime() !== new Date(r.spent_at).getTime() || when.precision !== r.time_precision;
    if (moved && !r.edited_at) {
      await db.query(`update spends set spent_at = $2, time_precision = $3 where id = $1`, [r.id, when.at, when.precision]);
    }
    await db.query(`update spend_evidence set ref_hash = coalesce($2, ref_hash), merchant_raw = $3, amount = $4, direction = $5, excerpt = $6 where id = $1`,
      [r.evidence_id, hash, alert.merchant, alert.amount, alert.direction, excerpt(mail.subject, cleanText(mail.text))]);
    const changed = r.amount !== alert.amount || r.merchant !== alert.merchant || r.category !== category || r.kind !== kind;
    if (!changed || r.edited_at) { if (moved && !r.edited_at) res.fixed++; else res.unchanged++; continue; }
    await db.query(
      `update spends set amount = $2, direction = $3, merchant = $4, merchant_raw = $4, merchant_key = $5, category = $6, kind = $7,
         my_share = case when my_share is not null and my_share > $2 then $2 else my_share end
       where id = $1`,
      [r.id, alert.amount, alert.direction, alert.merchant, key, category, kind],
    );
    res.fixed++;
  }
  // Spends you told Magnus about that a bank email filed separately: ask whether they're the same payment.
  for (const g of await db.query<{ id: string; amount: number; direction: "debit" | "credit"; spent_at: string; account: string | null; merchant: string | null; bank: string | null }>(
    `select id, amount::float8 as amount, direction, spent_at, account, merchant, bank from spends s
     where source = 'gmail' and deleted_at is null and status = 'confirmed' and reviewed_at is null
       and not exists (select 1 from spend_evidence e where e.spend_id = s.id and e.source <> 'gmail')`,
  )) {
    const m = await findMatch(db, { source: "gmail", amount: g.amount, direction: g.direction, at: g.spent_at, precision: "exact", account: g.account, merchant: g.merchant, sender: g.bank });
    if (m.kind === "none" || m.spendId === g.id) continue;
    const [other] = await db.query<{ source: string }>(`select source from spends where id = $1 and deleted_at is null`, [m.spendId]);
    if (!other || other.source === "gmail") continue;
    await db.query(`update spends set status = 'possible_duplicate', duplicate_of = $2 where id = $1`, [g.id, m.spendId]);
    res.asked = (res.asked ?? 0) + 1;
  }
  progress({ phase: "filing", total: rows.length, done: rows.length });
  await google.setResource("gmail.spends.reader", READER_VERSION);
  return res;
}

/** The earlier purchase a refund most likely belongs to: same merchant, at least as much, within 60 days. */
async function findRefunded(db: Db, ev: Evidence, key: string | null) {
  const [orig] = await db.query<{ id: string; amount: number; category: SpendCategory; spent_at: string }>(
    `select id, amount::float8 as amount, category, spent_at from spends
     where direction = 'debit' and deleted_at is null and status <> 'void' and amount >= $1
       and spent_at between $2::timestamptz - interval '60 days' and $2::timestamptz
       and (($3::text is not null and merchant_key = $3) or ($3::text is null and amount = $1))
     order by (amount = $1) desc, spent_at desc limit 1`,
    [ev.amount, ev.at, key],
  );
  return orig ?? null;
}

interface SpendRule { category: SpendCategory | null; essential: boolean | null; reason: string | null; subscription: string | null }

export async function spendRules(db: Db): Promise<Map<string, SpendRule>> {
  const rows = await db.query<SpendRule & { merchant_key: string }>(
    `select merchant_key, category, essential, reason, subscription from spend_rules`,
  );
  return new Map(rows.map((r) => [r.merchant_key, { category: r.category, essential: r.essential, reason: r.reason, subscription: r.subscription }]));
}

// ---------- spends the person tells Magnus about ----------

export interface LogSpendInput {
  amount: number;
  merchant?: string | null;
  reason?: string | null;
  notes?: string | null;
  category?: SpendCategory | null;
  /** YYYY-MM-DD in the person's time zone; null = today */
  spentOn?: string | null;
  paidVia?: "upi" | "card" | "netbanking" | "cash" | "wallet" | null;
  myShare?: number | null;
  splitWith?: string | null;
  essential?: boolean | null;
  direction?: "debit" | "credit";
  originalText?: string | null;
  source: "chat" | "app";
  captureId?: string | null;
}

export type LogSpendResult =
  | { outcome: "added"; spend: Spend }
  | { outcome: "merged"; spend: Spend; before: Spend; evidenceId: string; bankAmount: number; saidAmount: number; sender: string | null }
  | { outcome: "possible_duplicate"; spend: Spend; duplicateOf: Spend };

/**
 * Record a spend from chat or the + button. If a bank email for it is already in, the note joins
 * that spend (your why, the bank's amount and time) instead of counting it twice.
 */
export async function logSpend(db: Db, input: LogSpendInput, ctx: { today: string; timeZone: string; now?: Date }): Promise<LogSpendResult> {
  const day = input.spentOn ?? ctx.today;
  const isToday = day === ctx.today;
  // A spend said today is "around now"; an earlier day is that day, noon local.
  const at = isToday ? (ctx.now ?? new Date()).toISOString() : zonedNoon(day, ctx.timeZone);
  const ev: Evidence = {
    source: input.source, amount: input.amount, direction: input.direction ?? "debit", at, precision: "day",
    merchant: input.merchant ?? null, excerpt: input.originalText ?? null, captureId: input.captureId ?? null,
  };
  const key = merchantKey(input.merchant ?? null);
  const rules = await spendRules(db);
  const rule = key ? rules.get(key) : undefined;
  const match = ev.direction === "debit" ? await findMatch(db, ev) : { kind: "none" as const };
  if ((match.kind === "scored" || match.kind === "exact_ref") ) {
    const before = (await getSpend(db, match.spendId))!;
    // Not if the person already explained this one: two notes for one email would be odd; ask instead.
    if (!before.reason || before.reason_by !== "you") {
      const [evRow] = await db.query<{ id: string }>(
        `insert into spend_evidence (spend_id, source, at, amount, direction, merchant_raw, excerpt, match, capture_id)
         values ($1, $2, $3, $4, $5, $6, $7, 'scored', $8) returning id`,
        [match.spendId, input.source, at, input.amount, ev.direction, input.merchant ?? null, input.originalText ?? null, input.captureId ?? null],
      );
      await db.query(
        `update spends set reason = coalesce($2, reason), reason_by = case when $2::text is not null then 'you' else reason_by end,
           notes = coalesce($3, notes), category = coalesce($4, category), essential = coalesce($5, essential),
           paid_via = coalesce($6, paid_via), split_with = coalesce($7, split_with),
           my_share = case when $8::numeric is null then my_share else least($8::numeric, amount) end,
           capture_id = coalesce($9, capture_id), reviewed_at = now(),
           merchant = case when merchant is null or merchant like '%@%' then coalesce($10, merchant) else merchant end
         where id = $1`,
        [match.spendId, input.reason ?? null, input.notes ?? null, input.category ?? null, input.essential ?? null,
         input.paidVia ?? null, input.splitWith ?? null, input.myShare ?? null, input.captureId ?? null, input.merchant ?? null],
      );
      const after = (await getSpend(db, match.spendId))!;
      return { outcome: "merged", spend: after, before, evidenceId: evRow.id, bankAmount: after.amount, saidAmount: input.amount, sender: before.bank };
    }
  }
  const category = input.category ?? rule?.category ?? guessCategory(input.merchant ?? null, `${input.reason ?? ""} ${input.notes ?? ""} ${input.originalText ?? ""}`);
  // Two notes of the same amount at the same place on the same day: ask, don't guess.
  const [twin] = ev.direction === "debit"
    ? await db.query<{ id: string }>(
        `select s.id from spends s where s.deleted_at is null and s.status <> 'void' and s.direction = 'debit' and s.amount = $1
           and s.source in ('chat', 'app', 'manual') and to_char(s.spent_at at time zone $3, 'YYYY-MM-DD') = $2
           and ($4::text is null or s.merchant_key = $4) limit 1`,
        [input.amount, day, ctx.timeZone, key],
      )
    : [];
  const status = twin || match.kind === "ambiguous" ? "possible_duplicate" : "confirmed";
  const dupOf = twin?.id ?? (match.kind === "ambiguous" ? match.spendId : null);
  const kind = ev.direction === "credit" ? (input.splitWith ? "settlement" : "income") : category === "cash" ? "cash_withdrawal" : category === "transfers" ? "transfer" : "purchase";
  const [row] = await db.query<{ id: string }>(
    `insert into spends (source, direction, amount, currency, merchant, merchant_raw, merchant_key, category, spent_at, time_precision,
       original_text, parsed_by, reason, reason_by, notes, essential, paid_via, my_share, split_with, kind, status, duplicate_of, capture_id, reviewed_at)
     values ($1, $2, $3, 'INR', $4, $4, $5, $6, $7, 'day', $8, 'chat', $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, case when $17 = 'possible_duplicate' then null else now() end) returning id`,
    [input.source, ev.direction, input.amount, input.merchant ?? null, key, category, at, input.originalText ?? null,
     input.reason ?? null, input.reason ? "you" : null, input.notes ?? null, input.essential ?? rule?.essential ?? null,
     input.paidVia ?? null, input.myShare == null ? null : Math.min(input.myShare, input.amount), input.splitWith ?? null,
     kind, status, dupOf, input.captureId ?? null],
  );
  await addEvidence(db, row.id, ev, "new");
  const spend = (await getSpend(db, row.id))!;
  if (status === "possible_duplicate" && dupOf) return { outcome: "possible_duplicate", spend, duplicateOf: (await getSpend(db, dupOf))! };
  return { outcome: "added", spend };
}

/** Noon on a local date, as an instant: a spend said for "yesterday" has no clock time. */
export function zonedNoon(day: string, timeZone: string): string {
  return zonedTime(day, "12:00:00", timeZone);
}

/** A local date and clock time ("HH:MM:SS") in a time zone, as an instant. */
export function zonedTime(day: string, time: string, timeZone: string): string {
  const guess = new Date(`${day}T${time}Z`);
  const local = new Date(guess.toLocaleString("en-US", { timeZone }));
  const utc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() - (local.getTime() - utc.getTime())).toISOString();
}

// ---------- reading and fixing ----------

export interface Spend {
  id: string; source: string; direction: "debit" | "credit"; amount: number; currency: string; merchant: string | null;
  category: SpendCategory; account: string | null; bank: string | null; spent_at: string; original_text: string | null;
  parsed_by: string; edited_at: string | null; deleted_at: string | null;
  reason: string | null; reason_by: string | null; notes: string | null; my_share: number | null; split_with: string | null;
  settled_at: string | null; kind: string; essential: boolean | null; paid_via: string | null; time_precision: string;
  status: string; duplicate_of: string | null; refund_of: string | null; reviewed_at: string | null; capture_id: string | null;
}

export const SPEND_COLS = `id, source, direction, amount::float8 as amount, currency, merchant, category, account, bank, spent_at, original_text,
  parsed_by, edited_at, deleted_at, reason, reason_by, notes, my_share::float8 as my_share, split_with, settled_at, kind, essential,
  paid_via, time_precision, status, duplicate_of, refund_of, reviewed_at, capture_id`;

/** What counts toward "spent": your share of real purchases, not transfers, investments or void ones. */
export function counts(s: Pick<Spend, "direction" | "category" | "status" | "kind" | "deleted_at">): boolean {
  return s.direction === "debit" && !s.deleted_at && s.status !== "void" && !NOT_SPENDING.includes(s.category)
    && !["transfer", "wallet_load"].includes(s.kind);
}
export const share = (s: Pick<Spend, "amount" | "my_share">) => s.my_share ?? s.amount;

/** A month of spends with totals, in the person's time zone. Refunds take away from their category. */
export async function monthSpends(db: Db, month: string, timeZone: string) {
  const spends = await db.query<Spend>(
    `select ${SPEND_COLS} from spends
     where deleted_at is null and to_char(spent_at at time zone $2, 'YYYY-MM') = $1
     order by spent_at desc`,
    [month, timeZone],
  );
  const byCategory = new Map<string, number>();
  for (const s of spends) {
    if (counts(s)) byCategory.set(s.category, (byCategory.get(s.category) ?? 0) + share(s));
    else if (s.direction === "credit" && s.kind === "refund" && s.status !== "void" && !NOT_SPENDING.includes(s.category)) {
      byCategory.set(s.category, (byCategory.get(s.category) ?? 0) - s.amount);
    }
  }
  // Cash you logged came out of an ATM withdrawal already counted as "cash": don't count it twice.
  const cashLogged = spends.filter((s) => counts(s) && s.paid_via === "cash" && s.category !== "cash").reduce((a, s) => a + share(s), 0);
  if (cashLogged && byCategory.has("cash")) byCategory.set("cash", Math.max(0, byCategory.get("cash")! - cashLogged));
  const cats = [...byCategory].map(([category, amount]) => ({ category, amount: round(Math.max(0, amount)) })).filter((c) => c.amount > 0);
  return {
    month,
    spent: round(cats.reduce((a, c) => a + c.amount, 0)),
    // Money in, not counting refunds or your own money moving between accounts.
    received: round(spends.filter((s) => s.direction === "credit" && s.status !== "void" && !["refund", "reversal", "transfer"].includes(s.kind)
      && s.category !== "transfers").reduce((a, s) => a + s.amount, 0)),
    byCategory: cats.sort((a, b) => b.amount - a.amount),
    spends,
  };
}

/** Spent per month for the months up to `month` (oldest first), for the bar chart. */
export async function monthTotals(db: Db, month: string, timeZone: string, months = 6) {
  const out: { month: string; spent: number }[] = [];
  const [y, m] = month.split("-").map(Number);
  for (let i = months - 1; i >= 0; i--) {
    const key = new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7);
    out.push({ month: key, spent: (await monthSpends(db, key, timeZone)).spent });
  }
  return out;
}

export async function getSpend(db: Db, id: string): Promise<Spend | null> {
  const [s] = await db.query<Spend>(`select ${SPEND_COLS} from spends where id = $1`, [id]);
  return s ?? null;
}

export interface EvidenceRow {
  id: string; source: string; gmail_id: string | null; sender: string | null; at: string; amount: number; direction: string;
  account: string | null; merchant_raw: string | null; excerpt: string | null; parsed_by: string | null; match: string;
}

export async function spendDetail(db: Db, id: string) {
  const spend = await getSpend(db, id);
  if (!spend) return null;
  const evidence = await db.query<EvidenceRow>(
    `select id, source, gmail_id, sender, at, amount::float8 as amount, direction, account, merchant_raw, excerpt, parsed_by, match
     from spend_evidence where spend_id = $1 order by at`, [id],
  );
  const duplicateOf = spend.duplicate_of ? await getSpend(db, spend.duplicate_of) : null;
  const refundOf = spend.refund_of ? await getSpend(db, spend.refund_of) : null;
  const refunds = await db.query<Spend>(`select ${SPEND_COLS} from spends where refund_of = $1 and deleted_at is null`, [id]);
  return { spend, evidence, duplicateOf, refundOf, refunds };
}

export type SpendPatch = Partial<Pick<Spend, "amount" | "merchant" | "category" | "direction" | "reason" | "notes" | "essential" | "my_share" | "split_with" | "paid_via">>
  & { justThis?: boolean; spentOn?: string; reviewed?: boolean; settled?: boolean; restoreRule?: RuleUndo;
    /** The person picked Other themselves: it's sorted, so it leaves Sort unknowns. Any other category change clears this. */
    saidOther?: boolean };

/**
 * What a category change did to the merchant's rule and its other spends, so "Just this one" (or Undo)
 * can put it all back: the rule's category before (`hadRule` false = there was none) and each spend moved.
 */
export interface RuleUndo { hadRule: boolean; prev: SpendCategory | null; to: SpendCategory; moved: { id: string; category: SpendCategory }[] }

/**
 * Fix a spend. A new category (or essential flag) is remembered for the merchant unless `justThis`:
 * other spends at the same merchant that were never hand-edited move too, and future ones land there.
 */
export async function editSpend(db: Db, id: string, p: SpendPatch, timeZone = "Asia/Kolkata"):
  Promise<{ spend: Spend; alsoMoved: number; ruleUndo?: RuleUndo } | null> {
  return db.transaction(async (tx) => {
    const has = (k: keyof SpendPatch) => p[k] !== undefined;
    const [s] = await tx.query<{ id: string; merchant_key: string | null }>(
      `update spends set amount = coalesce($2, amount), merchant = case when $3::boolean then $4 else merchant end,
         merchant_key = case when $3::boolean then $7 else merchant_key end,
         category = coalesce($5, category), direction = coalesce($6, direction),
         reason = case when $8::boolean then $9 else reason end, reason_by = case when $8::boolean then (case when $9::text is null then null else 'you' end) else reason_by end,
         notes = case when $10::boolean then $11 else notes end,
         essential = case when $12::boolean then $13 else essential end,
         my_share = case when $14::boolean then least($15::numeric, coalesce($2, amount)) else my_share end,
         split_with = case when $16::boolean then $17 else split_with end,
         paid_via = case when $18::boolean then $19 else paid_via end,
         spent_at = case when $20::text is null then spent_at else $21::timestamptz end,
         time_precision = case when $20::text is null then time_precision else 'day' end,
         settled_at = case when $22::boolean is null then settled_at when $22 then now() else null end,
         kind = case when $5::text in ('transfers') and kind = 'purchase' then 'transfer'
                     when $5::text is not null and $5::text not in ('transfers') and kind = 'transfer' then 'purchase' else kind end,
         suggestion = case when $5::text is null then suggestion when $23::boolean then '{"kind":"said_other"}'::jsonb else null end,
         reviewed_at = coalesce(reviewed_at, now()), edited_at = now()
       where id = $1 returning id, merchant_key`,
      [id, p.amount ?? null, has("merchant"), p.merchant ?? null, p.category ?? null, p.direction ?? null, merchantKey(p.merchant ?? null),
       has("reason"), p.reason ?? null, has("notes"), p.notes ?? null, has("essential"), p.essential ?? null,
       has("my_share"), p.my_share ?? null, has("split_with"), p.split_with ?? null, has("paid_via"), p.paid_via ?? null,
       p.spentOn ?? null, p.spentOn ? zonedNoon(p.spentOn, timeZone) : null, p.settled ?? null,
       p.category === "other" && !!p.saidOther],
    );
    if (!s) return null;
    let alsoMoved = 0;
    let ruleUndo: RuleUndo | undefined;
    if (p.restoreRule && s.merchant_key) {
      // "Just this one" after the fact: the rule and the other spends go back to how they were.
      const r = p.restoreRule;
      if (r.hadRule) {
        await tx.query(`update spend_rules set category = $2, updated_at = now() where merchant_key = $1`, [s.merchant_key, r.prev]);
      } else if (!r.hadRule) {
        await tx.query(
          `delete from spend_rules where merchant_key = $1 and essential is null and reason is null and subscription is null`, [s.merchant_key],
        );
        // A rule that also holds need/want stays, but no longer files the payee anywhere.
        await tx.query(`update spend_rules set category = null, updated_at = now() where merchant_key = $1`, [s.merchant_key]);
      }
      for (const m of r.moved) {
        await tx.query(
          `update spends set category = $2 where id = $1 and merchant_key = $3 and edited_at is null and category = $4`,
          [m.id, m.category, s.merchant_key, r.to],
        );
      }
    } else if ((p.category || p.essential !== undefined) && s.merchant_key && !p.justThis) {
      if (p.category) {
        const [prev] = await tx.query<{ category: SpendCategory }>(`select category from spend_rules where merchant_key = $1`, [s.merchant_key]);
        ruleUndo = { hadRule: !!prev, prev: prev?.category ?? null, to: p.category, moved: [] };
      }
      await tx.query(
        `insert into spend_rules (merchant_key, category, essential) values ($1, $2, $3)
         on conflict (user_id, merchant_key) do update set category = coalesce(excluded.category, spend_rules.category),
           essential = case when $4::boolean then excluded.essential else spend_rules.essential end, updated_at = now()`,
        [s.merchant_key, p.category ?? null, p.essential ?? null, p.essential !== undefined],
      );
      if (p.category) {
        const moved = await tx.query<{ id: string; category: SpendCategory }>(
          `update spends s set category = $2 from (
             select id, category from spends where merchant_key = $1 and id <> $3 and edited_at is null and category <> $2 for update
           ) o where s.id = o.id returning s.id, o.category`,
          [s.merchant_key, p.category, id],
        );
        alsoMoved = moved.length;
        if (ruleUndo) ruleUndo.moved = moved;
      }
    }
    return { spend: (await getSpend(tx, id))!, alsoMoved, ...(ruleUndo ? { ruleUndo } : {}) };
  });
}

export async function setSpendDeleted(db: Db, id: string, deleted: boolean) {
  const [s] = await db.query<Spend>(
    `update spends set deleted_at = ${deleted ? "now()" : "null"} where id = $1 returning ${SPEND_COLS}`, [id],
  );
  return s ?? null;
}

/** "Same payment": fold `id` into `into`. Its reports move over, your words win, and it stops counting. */
export async function mergeSpends(db: Db, id: string, into: string): Promise<Spend | null> {
  if (id === into) return getSpend(db, id);
  return db.transaction(async (tx) => {
    let a = await getSpend(tx, id);
    let b = await getSpend(tx, into);
    if (!a || !b) return null;
    // Keep the bank's row (its amount, time and account) and fold your note into it.
    if (a.source === "gmail" && b.source !== "gmail") [a, b] = [b, a];
    id = a.id; into = b.id;
    await tx.query(`update spend_evidence set spend_id = $2, match = 'user_merged' where spend_id = $1`, [id, into]);
    const fromChat = a.source !== "gmail" && b.source === "gmail";
    await tx.query(
      `update spends set reason = coalesce(reason, $2), reason_by = case when reason is null and $2::text is not null then $3 else reason_by end,
         notes = coalesce(notes, $4), my_share = coalesce(my_share, $5), split_with = coalesce(split_with, $6),
         category = case when $7 then $8 else category end, status = 'confirmed', duplicate_of = null, reviewed_at = now()
       where id = $1`,
      [into, a.reason, a.reason_by, a.notes, a.my_share, a.split_with, fromChat, a.category],
    );
    await tx.query(`update spends set status = 'void', duplicate_of = $2, deleted_at = now() where id = $1`, [id, into]);
    return getSpend(tx, into);
  });
}

/** "Not the same payment": keep it as its own spend. */
export async function separateSpend(db: Db, id: string): Promise<Spend | null> {
  const [s] = await db.query<Spend>(
    `update spends set status = 'confirmed', duplicate_of = null, reviewed_at = now() where id = $1 returning ${SPEND_COLS}`, [id],
  );
  return s ?? null;
}

/** Take one report out of a spend it was wrongly merged into; it becomes a spend of its own. */
export async function detachEvidence(db: Db, evidenceId: string): Promise<Spend | null> {
  return db.transaction(async (tx) => {
    const [e] = await tx.query<EvidenceRow & { spend_id: string; capture_id: string | null }>(
      `select id, spend_id, source, gmail_id, sender, at, amount::float8 as amount, direction, account, merchant_raw, excerpt, parsed_by, match, capture_id
       from spend_evidence where id = $1`, [evidenceId],
    );
    if (!e) return null;
    const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from spend_evidence where spend_id = $1`, [e.spend_id]);
    if (n < 2) return getSpend(tx, e.spend_id);
    const orig = (await getSpend(tx, e.spend_id))!;
    if (e.gmail_id) await tx.query(`update spends set gmail_id = null where id = $1 and gmail_id = $2`, [orig.id, e.gmail_id]);
    const key = merchantKey(e.merchant_raw);
    const [row] = await tx.query<{ id: string }>(
      `insert into spends (gmail_id, source, direction, amount, currency, merchant, merchant_raw, merchant_key, category, account, bank,
         spent_at, time_precision, original_text, parsed_by, capture_id, reviewed_at)
       values ($1, $2, $3, $4, 'INR', $5, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now()) returning id`,
      [e.gmail_id, e.source, e.direction, e.amount, e.merchant_raw, key, e.source === "gmail" ? guessCategory(e.merchant_raw, "") : orig.category,
       e.account, e.sender, e.at, e.source === "gmail" ? "exact" : "day", e.excerpt, e.parsed_by ?? "code", e.capture_id],
    );
    await tx.query(`update spend_evidence set spend_id = $2, match = 'new' where id = $1`, [evidenceId, row.id]);
    return getSpend(tx, row.id);
  });
}

/** The person's own words win: delete a chat report, put the spend back as it was (Undo of a merge). */
export async function restoreSpend(db: Db, before: Spend, evidenceId?: string | null) {
  if (evidenceId) await db.query(`delete from spend_evidence where id = $1`, [evidenceId]);
  await db.query(
    `update spends set reason = $2, reason_by = $3, notes = $4, category = $5, essential = $6, paid_via = $7, split_with = $8,
       my_share = $9, capture_id = $10, merchant = $11, reviewed_at = $12, amount = $13, spent_at = $14, time_precision = $15,
       kind = $16, edited_at = $17, deleted_at = $18 where id = $1`,
    [before.id, before.reason, before.reason_by, before.notes, before.category, before.essential, before.paid_via, before.split_with,
     before.my_share, before.capture_id, before.merchant, before.reviewed_at, before.amount, before.spent_at, before.time_precision,
     before.kind, before.edited_at, before.deleted_at],
  );
}

const round = (n: number) => Math.round(n * 100) / 100;
