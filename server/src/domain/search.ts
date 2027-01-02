import type { Db } from "../db/db.js";
import type { BrainInput } from "../ai/brain.js";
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

/**
 * Everyday Hinglish words and what they're called in English, for finding only: "bijli ka bill" should find
 * "Pay the electricity bill". Nothing they said or stored is ever translated.
 */
const ENGLISH: Record<string, string> = {
  bijli: "electricity", paani: "water", pani: "water", gaadi: "car", gadi: "car", chini: "sugar", cheeni: "sugar", doodh: "milk", sabzi: "vegetables",
  phal: "fruit", khana: "food", nashta: "breakfast", ghar: "home", makaan: "house", kiraya: "rent", paisa: "money", paise: "money", kapde: "clothes",
  kapda: "clothes", dhobi: "laundry", joote: "shoes", jute: "shoes", kitab: "book", kitaab: "book", gaana: "song", gana: "song", gaane: "songs", daant: "dentist",
  dawai: "medicine", dawa: "medicine", dard: "pain", pahad: "mountains", pahaad: "mountains", samundar: "sea", safar: "trip", yatra: "trip", ghoomna: "travel",
  tohfa: "gift", janamdin: "birthday", shaadi: "wedding", saalgirah: "anniversary", dost: "friend", bhai: "brother", behen: "sister", beta: "son", beti: "daughter",
  biwi: "wife", pati: "husband", mummy: "mom", maa: "mom", papa: "dad", chaabi: "keys", chabi: "keys", dukaan: "shop", dukan: "shop", khareedna: "buy", kharidna: "buy",
  theek: "repaired", kharab: "broken", neend: "sleep", padhna: "read", dekhna: "watch", likhna: "write", naukri: "job", kaam: "work", khadi: "parked", parda: "curtain", sadak: "road",
};
const split = (text: string) => text.toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u);

/** The words with the English for any Hinglish ones added at the end. */
export function inEnglishToo(text: string): string {
  const add = [...new Set(split(text).flatMap((w) => (Object.hasOwn(ENGLISH, w) ? [ENGLISH[w]!] : [])))];
  return add.length ? `${text} (${add.join(" ")})` : text;
}

/** The words of a capture worth searching for, lower-cased, at most 12 (and the English for Hinglish ones). */
export function searchTerms(text: string): string[] {
  const words = [...new Set(split(text).filter((w) => w.length > 1 && !STOP.has(w)))].slice(0, 12);
  return [...new Set([...words, ...words.flatMap((w) => (Object.hasOwn(ENGLISH, w) ? [ENGLISH[w]!] : []))])];
}

/** Past this many things the index stops being cheap to read, and search by meaning is worth building. */
export const INDEX_LIMIT = 600;

/**
 * Everything stored, by title, newest first, and the last 40 messages in short. For a person's few hundred things
 * this beats search by meaning (embeddings): nothing to keep in sync, and the model itself matches
 * "woh Italian jagah" to the restaurant. About 25 tokens a thing with its id, 10 without.
 */
export async function titleIndex(db: Db, excludeCaptureId: string, limit = INDEX_LIMIT): Promise<NonNullable<BrainInput["index"]>> {
  const [things, chat] = await Promise.all([
    db.query<{ id: string; type: string; list: string | null; status: string; title: string }>(
      `select id, type, list, status, left(title, 90) as title from items where deleted_at is null order by updated_at desc limit $1`, [limit],
    ),
    db.query<{ day: string; said: string }>(
      `select captured_at::date::text as day, left(regexp_replace(coalesce(text, transcript, shared_url), '\\s+', ' ', 'g'), 120) as said from captures
       where status = 'processed' and undone_at is null and id <> $1 and coalesce(text, transcript, shared_url) is not null
       order by captured_at desc limit 40`, [excludeCaptureId],
    ),
  ]);
  return { things, chat: chat.map((c) => `${c.day}: ${c.said}`) };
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
