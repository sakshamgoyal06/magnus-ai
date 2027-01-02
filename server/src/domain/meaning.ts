import type { Embedder } from "../ai/embed.js";
import type { Db } from "../db/db.js";
import { inEnglishToo } from "./search.js";

/**
 * Finding stored things by what they mean (RAG). Word search finds "biryani" from "biryan"; it can't find Toscano
 * from "woh Italian jagah", or "Pay the electricity bill" from "bijli ka bill". Both run on every message and their
 * results are joined: words first, then meaning.
 *
 * Every text is compared with the message in memory. For a few thousand texts that takes a few milliseconds and
 * needs no index; past TEXTS, move the vectors into Postgres (pgvector).
 */
export const TEXTS = 2_000;
/** How long an answer waits for this. A slow start (the first message after a deploy) goes on without it. */
export const WAIT_MS = 1_500;
/** Below this, two texts are about different things. */
export const CLOSE = 0.28;

export interface Passage { kind: "item" | "journal" | "chat"; id: string; day: string; text: string }

/** What can be found: things, journal entries, and what they said in chat. */
export async function passages(db: Db, excludeCaptureId: string | null): Promise<Passage[]> {
  const rows = await db.query<Passage>(
    `(select 'item' as kind, id, updated_at::date::text as day,
        left(title || case when coalesce(original_text, '') not in ('', title) then '. ' || original_text else '' end
             || case when coalesce(notes, '') <> '' then '. ' || notes else '' end, 400) as text
      from items where deleted_at is null order by updated_at desc limit $2)
     union all
     (select 'journal', id, entry_date::text, left(coalesce(summary, original_text, transcript), 400)
      from journal_entries where kind <> 'mood' and coalesce(summary, original_text, transcript) is not null order by entry_date desc limit 400)
     union all
     (select 'chat', id, captured_at::date::text, left(coalesce(text, transcript), 400)
      from captures where status = 'processed' and undone_at is null and id is distinct from $1::uuid and length(coalesce(text, transcript)) > 12
      order by captured_at desc limit 600)`,
    [excludeCaptureId, TEXTS],
  );
  return rows.filter((r) => r.text.trim());
}

export interface Near { passage: Passage; score: number }

/** The passages closest in meaning to these words, best first. Empty when it can't be told in time. */
export async function closest(embedder: Embedder, words: string, all: Passage[], opts: { items?: number; others?: number; waitMs?: number } = {}): Promise<Near[]> {
  if (!all.length || !words.trim()) return [];
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), opts.waitMs ?? WAIT_MS); });
  const work = embedder.embed([inEnglishToo(words).slice(0, 600), ...all.map((p) => p.text)]);
  // Left running when it is late, so the next message finds it done.
  work.catch((e) => console.error("search by meaning failed", e instanceof Error ? e.message : e));
  const vectors = await Promise.race([work.catch(() => null), late]).finally(() => clearTimeout(timer));
  if (!vectors) return [];
  const [q, ...rest] = vectors;
  const near = rest.map((v, i) => ({ passage: all[i]!, score: v.reduce((sum, x, k) => sum + x * q![k]!, 0) }))
    .filter((n) => n.score >= CLOSE).sort((a, b) => b.score - a.score);
  return [
    ...near.filter((n) => n.passage.kind === "item").slice(0, opts.items ?? 8),
    ...near.filter((n) => n.passage.kind !== "item").slice(0, opts.others ?? 4),
  ];
}

/** Earlier words of theirs that fit this message, one line each, for his context. */
export function describeNear(near: Near[]): string[] {
  const lines = near.filter((n) => n.passage.kind !== "item")
    .map(({ passage: p }) => `- ${p.day} | ${p.kind === "journal" ? "journal" : "said in chat"} | ${p.text.replace(/\s+/g, " ").trim().slice(0, 240)}`);
  return lines.length ? ["Earlier words of theirs close to this message (use them only if they really fit):", ...lines] : [];
}
