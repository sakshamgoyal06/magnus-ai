import type { SaveItem } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { searchTerms } from "./search.js";
import { addDays } from "./time.js";

/**
 * Filing rules that don't need a model: which open items Magnus sees, the "when" for things said
 * without one, and when a filing is worth a second look.
 */

export interface OpenItem { id: string; title: string; type: string; list: string | null; status: string }

/** How many open items Magnus sees per capture. Fewer, closer ones file better than all of them. */
export const CLOSEST_OPEN = 15;

/**
 * Match before make: the open items this capture most likely refers to, instead of every open item.
 * In order: items sharing words with the message (so "paid the electricity bill" finds the bill
 * todo), things due today or slipped (for "done", "what's left?"), and the last few filed (for
 * "no, that's a book" right after).
 */
export async function closestOpen(db: Db, words: string | null, today: string, timeZone: string, limit = CLOSEST_OPEN): Promise<OpenItem[]> {
  const open = `deleted_at is null and status in ('active','doing','paused')`;
  const terms = words ? searchTerms(words) : [];
  const [matched, due, recent] = await Promise.all([terms.length
    ? db.query<OpenItem>(
        `select id, title, type, list, status from items
         where ${open}
           and to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(original_text, '') || ' ' || coalesce(notes, '')) @@ to_tsquery('simple', $1)
         order by ts_rank(to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(original_text, '') || ' ' || coalesce(notes, '')), to_tsquery('simple', $1)) desc,
                  updated_at desc
         limit $2`,
        [terms.map((t) => `${t}:*`).join(" | "), 10],
      )
    : Promise.resolve([] as OpenItem[]),
  db.query<OpenItem>(
    `select id, title, type, list, status from items
     where ${open} and type <> 'event'
       and coalesce(due_date, (remind_at at time zone $2)::date) <= $1::date
     order by coalesce(due_date, (remind_at at time zone $2)::date) desc limit 5`,
    [today, timeZone],
  ),
  db.query<OpenItem>(
    `select id, title, type, list, status from items where ${open} order by created_at desc limit 5`,
  )]);
  const seen = new Set<string>();
  const out: OpenItem[] = [];
  for (const i of [...matched, ...due, ...recent]) {
    if (seen.has(i.id) || out.length >= limit) continue;
    seen.add(i.id);
    out.push(i);
  }
  return out;
}

/** Kinds that are something to do, so they must come back at some point. */
const NEEDS_WHEN = new Set(["todo", "follow_up", "waiting_on", "reminder"]);

/** The date to fall back on when nothing was said: "this weekend" for errands, otherwise tomorrow, a check-in in 3 days for things owed. */
export function defaultDue(a: Pick<SaveItem, "type" | "fit">, today: string): string {
  if (a.type === "waiting_on" || a.type === "follow_up") return addDays(today, 3);
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 Sunday .. 6 Saturday
  const errand = a.fit?.where === "out" || a.fit?.needs?.includes("out") || a.fit?.where === "home";
  if (errand) {
    if (dow === 6 || dow === 0) return today;
    return addDays(today, 6 - dow);
  }
  return addDays(today, 1);
}

/**
 * Every action gets a when. If Magnus left a todo, reminder, follow-up or waiting-on with no date or
 * time, a sensible one is filled in and the card says it was picked for you.
 */
export function ensureWhen(a: SaveItem, today: string): { item: SaveItem; guessed: boolean } {
  if (!NEEDS_WHEN.has(a.type)) return { item: a, guessed: !!a.when_guessed };
  if (a.due_date || a.remind_at || a.event_start) return { item: a, guessed: !!a.when_guessed };
  return { item: { ...a, due_date: defaultDue(a, today) }, guessed: true };
}

export type CheckReason = "date" | "new_person" | "new_list" | "close_call";

/** The confidence a filing is stored with when one of the check rules fired: shown as a guess, one tap to fix. */
export const CHECK_CONFIDENCE = 0.7;
/** Stored when nothing fired. The model's own number is not trusted for this (it sat at 0.6-0.85 whether right or wrong). */
export const SURE_CONFIDENCE = 0.95;

/**
 * Rule-based unsure mark. A filing gets a light "check" when the two top guesses are close (the model
 * named another place and wasn't sure), a new person or list was made, or the date was picked for you.
 * Only the placement reasons lower the stored confidence; a picked date shows on the card as its own line.
 */
export function checkReasons(r: {
  modelConfidence: number | null | undefined; alternatives: number; createdPerson: boolean; createdList: boolean; whenGuessed: boolean;
}): { reasons: CheckReason[]; confidence: number } {
  const reasons: CheckReason[] = [];
  if (r.alternatives > 0 && (r.modelConfidence ?? 1) < 0.75) reasons.push("close_call");
  if (r.createdList) reasons.push("new_list");
  if (r.createdPerson) reasons.push("new_person");
  if (r.whenGuessed) reasons.push("date");
  const placementUnsure = reasons.some((x) => x !== "date");
  return { reasons, confidence: placementUnsure ? CHECK_CONFIDENCE : SURE_CONFIDENCE };
}
