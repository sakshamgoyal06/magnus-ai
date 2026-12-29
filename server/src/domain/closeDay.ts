import type { Journaler } from "../ai/journal.js";
import type { Counted } from "./counting.js";
import type { Db } from "../db/db.js";
import { dayFacts, describeFacts, digestOf, plainReview, type DayDigest } from "./dayReview.js";
import { createEntry, getEntry, type JournalDeps, type Recall } from "./journal.js";
import { describeNow, localDate } from "./time.js";
import { recordUsage } from "./usage.js";

/**
 * Close the day: the evening wind-down. The person looks back, clears what's open, says how it was, and
 * Magnus answers with a short review of the whole day. A closed day is kept in app_meta under
 * day_close:<date>, like the Sunday sweep, so it needs no table of its own.
 */
export interface Closing {
  day: string;
  closedAt: string;
  mood: number | null;
  energy: number | null;
  review: string;
  /** magnus: written by Claude. code: the day's numbers, when Claude couldn't be reached. */
  by: "magnus" | "code";
  /** The journal entry the words became; the review is also that entry's reply. */
  entryId: string | null;
  clientId: string;
  digest: DayDigest;
  recall?: Recall | null;
  /** What the words counted, for the review on screen. The entry holds the real one, so it isn't kept here. */
  counted?: Counted[];
}

const KEY = "day_close:";
const isKey = `left(key, ${KEY.length}) = '${KEY}'`;

export async function getClosing(db: Db, day: string): Promise<Closing | null> {
  const [r] = await db.query<{ value: Closing }>(`select value from app_meta where key = $1`, [KEY + day]);
  return r?.value ?? null;
}

export async function listClosings(db: Db, limit = 60): Promise<Closing[]> {
  const rows = await db.query<{ value: Closing }>(`select value from app_meta where ${isKey} order by key desc limit $1`, [limit]);
  return rows.map((r) => r.value);
}

export interface CloseInput {
  day: string;
  clientId: string;
  kind: "voice" | "text";
  text?: string | null;
  mood?: number | null;
  energy?: number | null;
  /** Titles from the phone's calendar: the server doesn't hold it. */
  calendar?: string[];
}

/**
 * Closing never fails on Claude: the words are saved first, and without an answer the review is the
 * day's own numbers. The same clientId twice (a retry) returns what the first one did.
 */
export async function closeDay(deps: JournalDeps & { allowAi?: () => Promise<boolean> }, input: CloseInput): Promise<Closing> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const before = await getClosing(db, input.day);
  if (before && (before.clientId === input.clientId || (!input.text?.trim() && input.mood == null))) {
    return { ...before, counted: before.entryId ? (await getEntry(db, before.entryId))?.structured?.counted ?? [] : [] };
  }

  const calendar = (input.calendar ?? []).slice(0, 10);
  const words = input.text?.trim() || null;
  const ai = deps.allowAi ? await deps.allowAi() : true;
  let review: string | null = null;
  let entryId: string | null = null;
  let recall: Recall | null = null;
  let mood = input.mood ?? null;
  let counted: Counted[] = [];

  if (words || mood != null) {
    const view = await createEntry(
      ai ? deps : { ...deps, journaler: PAUSED },
      { clientId: input.clientId, kind: words ? input.kind : "mood", text: words, mood, energy: input.energy, entryDate: input.day, calendar, closing: true },
    );
    entryId = view.entry.id;
    mood = view.entry.mood;
    recall = view.recall;
    counted = view.counted;
    if (words) review = view.entry.reply;
  }

  const facts = await dayFacts(db, input.day, deps.timeZone);
  // No words this time (or Claude couldn't read them): review the day from what's known.
  if (!review && !words && ai && deps.journaler.dayReview) {
    try {
      const r = await deps.journaler.dayReview({
        day: input.day, now: describeNow(now, deps.timeZone), facts: describeFacts(facts, calendar), mood, energy: input.energy ?? null,
        entries: facts.entries.filter((e) => e.kind !== "mood" && e.summary).map((e) => e.summary!),
      });
      await recordUsage(db, "day_review", r.model, r.usage, localDate(now, deps.timeZone));
      review = r.text;
    } catch (e) {
      console.error("day review", e instanceof Error ? e.message : e);
    }
  }

  const closing: Closing = {
    day: input.day, closedAt: now.toISOString(), mood: mood ?? before?.mood ?? null, energy: input.energy ?? null, review: review ?? plainReview(facts),
    by: review ? "magnus" : "code", entryId, clientId: input.clientId, digest: digestOf(facts), recall,
  };
  await db.query(
    `insert into app_meta (key, value) values ($1, $2::jsonb)
     on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`,
    [KEY + input.day, JSON.stringify(closing)],
  );
  return { ...closing, counted };
}

/** Over today's AI limit: the words are still saved, unread, and the hourly job reads them later. */
const PAUSED: Journaler = { structure: async () => ({ structured: null }) };

// ---------------------------------------------------------------- the evening nudge

export interface EveningNudge { on: boolean; time: string }
export const DEFAULT_NUDGE: EveningNudge = { on: true, time: "22:00" };

export async function eveningNudge(db: Db): Promise<EveningNudge> {
  const [r] = await db.query<{ value: EveningNudge }>(`select value from app_meta where key = 'evening_nudge'`);
  return { ...DEFAULT_NUDGE, ...r?.value };
}

export async function setEveningNudge(db: Db, n: EveningNudge): Promise<EveningNudge> {
  await db.query(
    `insert into app_meta (key, value) values ('evening_nudge', $1::jsonb)
     on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`,
    [JSON.stringify(n)],
  );
  return n;
}
