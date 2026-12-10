import type { Db } from "../db/db.js";
import type { Item } from "./types.js";

/** Words that carry no meaning for search, in English and Hinglish. */
const STOP = new Set([
  "a", "an", "the", "and", "or", "but", "to", "of", "in", "on", "at", "for", "with", "from", "by", "is", "are", "was", "were",
  "be", "it", "this", "that", "my", "me", "i", "you", "we", "our", "your", "what", "where", "when", "who", "how", "which",
  "did", "do", "does", "have", "has", "had", "can", "could", "should", "would", "will", "just", "also", "please", "add", "put",
  "save", "remind", "reminder", "list", "about", "some", "any", "there", "here", "then", "than", "so", "if", "not", "no", "yes",
  "ka", "ki", "ke", "ko", "se", "hai", "hain", "tha", "thi", "aur", "ya", "kya", "kab", "kahan", "mera", "meri", "mere", "main",
  "mujhe", "hum", "ek", "bhi", "toh", "to", "na", "nahi", "karna", "karo", "kar", "wala", "wali", "liye", "par", "pe",
]);

/** The words of a capture worth searching for, lower-cased, at most 12. */
export function searchTerms(text: string): string[] {
  const words = text.toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !STOP.has(w));
  return [...new Set(words)].slice(0, 12);
}

export interface Found extends Item { rank: number }

/**
 * Things you've stored that share words with this text: open and finished items, memories,
 * principles, ideas, anything not deleted. Used for Ask ("where did I park?") and to match
 * before making something new. Postgres full-text, any word may match, best first.
 */
export async function searchItems(db: Db, text: string, limit = 15): Promise<Found[]> {
  const terms = searchTerms(text);
  if (!terms.length) return [];
  // Prefix match so "biryan" finds "biryani"; terms are letters and digits only, so safe to join.
  const query = terms.map((t) => `${t}:*`).join(" | ");
  return db.query<Found>(
    `select *, ts_rank(to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(original_text, '') || ' ' || coalesce(notes, '')),
                       to_tsquery('simple', $1)) as rank
     from items
     where deleted_at is null
       and to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(original_text, '') || ' ' || coalesce(notes, '')) @@ to_tsquery('simple', $1)
     order by rank desc, updated_at desc
     limit $2`,
    [query, limit],
  );
}
