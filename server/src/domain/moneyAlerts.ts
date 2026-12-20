import type { Db } from "../db/db.js";
import type { Google } from "../google/google.js";
import { CATEGORY_LABEL } from "./money.js";
import { counts, getSpend, merchantKey, share, type Spend, type SpendCategory } from "./spends.js";

/**
 * Money alerts: the few things about money worth a notification, worked out by code (no AI). A big or
 * unusual spend right after Gmail is read, Gmail needing a reconnect, or Gmail gone quiet. Each is
 * stored once (by key); the phone pulls unseen ones and shows them.
 */

export const BIG_SPEND = 10_000;
/** "Unusual" = at least this many times the usual (median) spend in its category, and at least MIN_UNUSUAL. */
export const UNUSUAL_TIMES = 3;
export const MIN_UNUSUAL = 2_000;
export const NEW_PAYEE_MIN = 3_000;

export type AlertKind = "big_spend" | "unusual" | "double_charge" | "new_payee" | "gmail_reconnect" | "gmail_quiet";
export interface MoneyAlert {
  id: string; kind: AlertKind; key: string; title: string; body: string | null; url: string | null;
  spend_id: string | null; seen_at: string | null; created_at: string;
}

const fmt = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** What the last 90 days look like per category: the usual (median) single spend, from 5+ spends. */
export interface History { usual: Map<SpendCategory, number>; payees: Set<string> }

export async function spendHistory(db: Db, before: string, exclude: string[] = []): Promise<History> {
  const rows = await db.query<Pick<Spend, "id" | "amount" | "my_share" | "category" | "direction" | "status" | "kind" | "deleted_at">>(
    `select id, amount::float8 as amount, my_share::float8 as my_share, category, direction, status, kind, deleted_at, merchant_key
     from spends where deleted_at is null and spent_at < $1::timestamptz and spent_at >= $1::timestamptz - interval '90 days'
       and not (id = any($2::uuid[]))`,
    [before, exclude],
  );
  const by = new Map<SpendCategory, number[]>();
  for (const r of rows) if (counts(r)) by.set(r.category, [...(by.get(r.category) ?? []), share(r)]);
  const usual = new Map<SpendCategory, number>();
  for (const [c, xs] of by) { const m = median(xs); if (m != null && xs.length >= 5) usual.set(c, m); }
  const payees = new Set((await db.query<{ k: string }>(
    `select distinct merchant_key as k from spends where merchant_key is not null and deleted_at is null and not (id = any($1::uuid[]))`, [exclude],
  )).map((r) => r.k));
  return { usual, payees };
}

/** Why a spend stands out, in a few words, or null. Used for alerts and the "Unusual" filter. */
export function unusualReason(s: Pick<Spend, "amount" | "my_share" | "category" | "direction" | "status" | "kind" | "deleted_at">, h: Pick<History, "usual">): string | null {
  if (!counts(s)) return null;
  const amt = share(s);
  if (amt >= BIG_SPEND) return "big";
  const u = h.usual.get(s.category);
  if (u && amt >= MIN_UNUSUAL && amt >= UNUSUAL_TIMES * u) return `${Math.round(amt / u)}× your usual ${CATEGORY_LABEL[s.category].toLowerCase()}`;
  return null;
}

async function addAlert(db: Db, a: { kind: AlertKind; key: string; title: string; body?: string | null; url?: string | null; spendId?: string | null }) {
  const r = await db.query<{ id: string }>(
    `insert into money_alerts (kind, key, title, body, url, spend_id) values ($1, $2, $3, $4, $5, $6)
     on conflict (user_id, key) do nothing returning id`,
    [a.kind, a.key, a.title, a.body ?? null, a.url ?? null, a.spendId ?? null],
  );
  return r.length > 0;
}

/** After Gmail is read: one alert for each new spend that is big, unusual, a double charge or a big first payment. */
export async function checkNewSpends(db: Db, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const spends = (await Promise.all(ids.map((id) => getSpend(db, id)))).filter((s): s is Spend => !!s && counts(s));
  if (!spends.length) return 0;
  const earliest = spends.map((s) => s.spent_at).sort()[0];
  const h = await spendHistory(db, earliest, ids);
  let made = 0;
  for (const s of spends) {
    const amt = share(s);
    const who = s.merchant ?? "someone";
    const url = `lifeos://spend/${s.id}`;
    const key = merchantKey(s.merchant);
    const [twin] = key ? await db.query<{ id: string }>(
      `select id from spends where merchant_key = $1 and id <> $2 and amount = $3 and deleted_at is null and status = 'confirmed'
         and direction = 'debit' and abs(extract(epoch from spent_at - $4::timestamptz)) < 86400 limit 1`,
      [key, s.id, s.amount, s.spent_at],
    ) : [];
    const why = unusualReason(s, h);
    let alert: { kind: AlertKind; title: string; body: string } | null = null;
    if (why === "big") alert = { kind: "big_spend", title: `${fmt(amt)} just went out`, body: `To ${who}${s.category === "other" ? ". Tap to say what it was." : "."}` };
    else if (twin) alert = { kind: "double_charge", title: `${who} charged ${fmt(s.amount)} twice`, body: "Two payments of the same amount within a day. Worth a look." };
    else if (why) alert = { kind: "unusual", title: `${fmt(amt)} to ${who}`, body: `That's ${why}.` };
    else if (key && !h.payees.has(key) && amt >= NEW_PAYEE_MIN) {
      alert = { kind: "new_payee", title: `${fmt(amt)} to someone new`, body: `First payment to ${who}.` };
    }
    if (alert && (await addAlert(db, { ...alert, key: `spend:${s.id}`, url, spendId: s.id }))) made++;
  }
  return made;
}

/**
 * Gmail's health, once per job run: a reconnect alert when Google turned the sign-in down, and a
 * "gone quiet" alert when no bank email has been read in 2 days although they usually come daily.
 */
export async function checkGmail(db: Db, google: Google, now = new Date()): Promise<AlertKind | null> {
  const st = await google.status();
  if (st.needsReconnect) {
    const since = (st.needsReconnectSince ?? now.toISOString()).slice(0, 10);
    await addAlert(db, {
      kind: "gmail_reconnect", key: `gmail_reconnect:${since}`, title: "Gmail stopped for Money",
      body: "Google ended the sign-in. Tap to reconnect so spends keep coming in.", url: "lifeos://settings",
    });
    return "gmail_reconnect";
  }
  if (!st.features.gmail) return null;
  // "Usually daily": 10+ bank emails in the 14 days before the last one.
  const [r] = await db.query<{ last: string | null; recent: number }>(
    `with g as (select at from spend_evidence where source = 'gmail')
     select max(at) as last, (select count(*) from g where at > (select max(at) from g) - interval '14 days')::int as recent from g`,
  );
  if (!r?.last || r.recent < 10) return null;
  if (now.getTime() - new Date(r.last).getTime() < 48 * 3600_000) return null;
  await addAlert(db, {
    kind: "gmail_quiet", key: `gmail_quiet:${r.last.slice(0, 10)}`, title: "No bank emails for 2 days",
    body: "LifeOS hasn't seen a payment email since then. Check Gmail is still connected.", url: "lifeos://spends",
  });
  return "gmail_quiet";
}

export async function unseenAlerts(db: Db): Promise<MoneyAlert[]> {
  return db.query<MoneyAlert>(`select * from money_alerts where seen_at is null order by created_at limit 20`);
}

export async function markAlertSeen(db: Db, id: string) {
  await db.query(`update money_alerts set seen_at = now() where id = $1`, [id]);
}
