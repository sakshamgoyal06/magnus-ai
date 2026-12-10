import type { Db } from "../db/db.js";

export interface Lesson {
  id: string;
  words: string;
  from_type: string | null;
  from_list: string | null;
  to_type: string | null;
  to_list: string | null;
  created_at: string;
}

/** A fix you made to where something was filed. The router reads the latest ones next time. */
export async function recordLesson(
  db: Db, l: { words: string; fromType: string | null; fromList: string | null; toType: string | null; toList: string | null },
): Promise<Lesson | null> {
  if (l.fromType === l.toType && l.fromList === l.toList) return null;
  const [row] = await db.query<Lesson>(
    `insert into routing_lessons (words, from_type, from_list, to_type, to_list) values ($1,$2,$3,$4,$5) returning *`,
    [l.words.slice(0, 300), l.fromType, l.fromList, l.toType, l.toList],
  );
  return row ?? null;
}

export async function recentLessons(db: Db, limit = 30): Promise<Lesson[]> {
  return db.query<Lesson>(`select * from routing_lessons order by created_at desc limit $1`, [limit]);
}

export async function deleteLesson(db: Db, id: string): Promise<boolean> {
  return (await db.query(`delete from routing_lessons where id = $1 returning id`, [id])).length > 0;
}

/** One line per lesson for the prompt: "“call the CA about ITR” → todo (not list_item on ideas)". */
export function describeLesson(l: Lesson): string {
  const to = [l.to_type, l.to_list ? `on ${l.to_list}` : null].filter(Boolean).join(" ");
  const from = [l.from_type, l.from_list ? `on ${l.from_list}` : null].filter(Boolean).join(" ");
  return `"${l.words}" → ${to || "unsorted"}${from ? ` (not ${from})` : ""}`;
}
