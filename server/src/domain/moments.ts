import type { Db } from "../db/db.js";
import { getItem } from "./items.js";
import type { Item, Pillar } from "./types.js";

/** `photo`: photos follow it, so it may come without words. */
export interface NewMoment { id: string; text: string; photo?: boolean; pillar?: Pillar | null; at?: string | null }

/** The first line is the title; anything longer is kept whole in original_text. */
export function momentTitle(text: string): string {
  const line = text.trim().split("\n")[0]!.trim();
  if (!line) return "Photo"; // only a photo, no words
  if (line.length <= 120) return line;
  const cut = line.slice(0, 119);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 60 ? cut.lastIndexOf(" ") : 119)}…`;
}

/**
 * A moment written in the Journal: saved as it is, with no model in between. The phone picks the id, so
 * sending it again after a lost answer lands on the same one. Null when that moment has been deleted since.
 */
export async function addMoment(db: Db, m: NewMoment): Promise<Item | null> {
  await db.query(
    `insert into items (id, type, title, original_text, pillar, source, created_at)
     values ($1, 'moment', $2, $3, $4, 'app', least(coalesce($5::timestamptz, now()), now()))
     on conflict (id) do nothing`,
    [m.id, momentTitle(m.text), m.text.trim() || null, m.pillar ?? null, m.at ?? null],
  );
  return getItem(db, m.id);
}
