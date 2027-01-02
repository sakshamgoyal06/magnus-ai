import { readReply } from "../ai/receipts.js";
import type { Db } from "../db/db.js";
import { searchItems, searchTerms, type Found } from "./search.js";

/**
 * Ask: one search over everything you've told LifeOS. Things (todos, list entries, memories,
 * ideas), people, journal entries, money and what you said in chat. Plain Postgres, no AI, so it
 * is instant and free; Chat uses the same hits to answer a question in words.
 */

export interface AskPerson { id: string; name: string; aliases: string[]; relation: string | null; birthday: string | null; notes: string | null; tastes: string | null }
export interface AskJournal { id: string; entry_date: string; text: string; summary: string | null }
export interface AskSpend { id: string; amount: number; direction: string; merchant: string | null; category: string; spent_at: string }
export interface AskChat { id: string; captured_at: string; said: string; reply: string | null }

export interface AskResult {
  q: string;
  items: Found[];
  people: AskPerson[];
  journal: AskJournal[];
  spends: AskSpend[];
  chat: AskChat[];
}

/** Terms as `%term%` patterns for ilike. Terms are letters and digits only, so no escaping is needed. */
const likes = (terms: string[]) => terms.map((t) => `%${t}%`);
/** to_tsquery text: any term, prefix match ("biryan" finds "biryani"). */
const tsq = (terms: string[]) => terms.map((t) => `${t}:*`).join(" | ");

export async function askEverything(db: Db, q: string, opts: { limit?: number } = {}): Promise<AskResult> {
  const terms = searchTerms(q);
  const empty: AskResult = { q, items: [], people: [], journal: [], spends: [], chat: [] };
  if (!terms.length) return empty;
  const n = opts.limit ?? 10;
  const [items, people, journal, spends, chat] = await Promise.all([
    searchItems(db, q, n * 2),
    db.query<AskPerson>(
      `select id, name, aliases, relation, birthday::text as birthday, notes, tastes from people
       where deleted_at is null and (
         name ilike any($1) or relation ilike any($1) or notes ilike any($1) or tastes ilike any($1)
         or exists (select 1 from unnest(aliases) a where a ilike any($1)))
       order by updated_at desc limit $2`,
      [likes(terms), n],
    ),
    db.query<AskJournal>(
      `select id, entry_date::text as entry_date, coalesce(original_text, transcript, '') as text, summary from journal_entries
       where kind <> 'mood'
         and to_tsvector('simple', coalesce(original_text, '') || ' ' || coalesce(transcript, '') || ' ' || coalesce(summary, ''))
             @@ to_tsquery('simple', $1)
       order by ts_rank(to_tsvector('simple', coalesce(original_text, '') || ' ' || coalesce(transcript, '') || ' ' || coalesce(summary, '')),
                        to_tsquery('simple', $1)) desc, captured_at desc
       limit $2`,
      [tsq(terms), n],
    ),
    db.query<AskSpend>(
      `select id, amount, direction, merchant, category, spent_at from spends
       where deleted_at is null and (merchant ilike any($1) or category ilike any($1) or original_text ilike any($1))
       order by spent_at desc limit $2`,
      [likes(terms.slice(0, 6)), n],
    ),
    db.query<AskChat>(
      `select id, captured_at, coalesce(text, transcript, shared_url, '') as said, reply from captures
       where status = 'processed' and undone_at is null
         and to_tsvector('simple', coalesce(text, '') || ' ' || coalesce(transcript, '') || ' ' || coalesce(reply, ''))
             @@ to_tsquery('simple', $1)
       order by captured_at desc limit $2`,
      [tsq(terms), Math.min(n, 5)],
    ),
  ]);
  return { q, items, people, journal, spends, chat };
}

/** True when a message reads as a question to look something up ("where did I park?", "car service kab hai"). */
export function looksLikeQuestion(text: string | null | undefined): boolean {
  const t = (text ?? "").trim().toLowerCase();
  if (!t || t.length > 400) return false;
  if (/\?\s*$/.test(t)) return true;
  if (/^(what|when|where|who|whom|which|how|did|do|does|is|are|was|were|have|has|had|tell me|show me|find)\b/.test(t)) return true;
  return /\b(kab|kahan|kahaan|kaun|kitna|kitne|kitni|kaunsa|konsa|kya tha|kya thi|kya hai)\b/.test(t);
}

/**
 * Lines for Magnus's context when the message is a question: people, journal, money and earlier
 * chat that match its words. Things are left out: the organize context already carries them.
 */
export function describeRecall(r: AskResult, opts: { includeItems: boolean; max?: number }): string[] {
  const max = opts.max ?? 6;
  const out: string[] = [];
  const clip = (s: string | null | undefined, n = 200) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  if (opts.includeItems && r.items.length) {
    out.push("Stored things that match the question (type | list | status | title | their words):");
    for (const i of r.items.slice(0, max)) {
      out.push(`- ${i.type} | ${i.list ?? "-"} | ${i.status} | ${i.title} | ${clip(i.original_text ?? i.notes, 160) || "-"}`);
    }
  }
  if (r.people.length) {
    out.push("People that match (name | also called | relation | birthday | notes):");
    for (const p of r.people.slice(0, max)) {
      out.push(`- ${p.name} | ${p.aliases.join(", ") || "-"} | ${p.relation ?? "-"} | ${p.birthday ?? "-"} | ${clip([p.notes, p.tastes].filter(Boolean).join("; "), 160) || "-"}`);
    }
  }
  if (r.journal.length) {
    out.push("Journal entries that match (day: their words):");
    for (const j of r.journal.slice(0, max)) out.push(`- ${j.entry_date}: ${clip(j.text || j.summary)}`);
  }
  if (r.spends.length) {
    out.push("Spends that match (date | amount | merchant | category):");
    for (const s of r.spends.slice(0, max)) {
      out.push(`- ${s.spent_at.slice(0, 10)} | ${s.direction === "credit" ? "+" : ""}₹${s.amount} | ${s.merchant ?? "-"} | ${s.category}`);
    }
  }
  if (r.chat.length) {
    out.push("Earlier chat that matches (date | they said | you answered):");
    for (const c of r.chat.slice(0, Math.min(max, 4))) out.push(`- ${c.captured_at.slice(0, 10)} | ${clip(c.said, 160)} | ${clip(readReply(c.reply).text, 160) || "-"}`);
  }
  return out;
}
