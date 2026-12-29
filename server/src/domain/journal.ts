import { journaled } from "./routines.js";
import { recordUsage } from "./usage.js";
import { ENERGIES, MOODS, scale, type Journaler, type Structured } from "../ai/journal.js";
import type { Transcriber } from "../ai/transcribe.js";
import type { Db } from "../db/db.js";
import { applyCounts, countables, sure, takeBack, type Counted } from "./counting.js";
import { closingDay, dayFacts, describeFacts } from "./dayReview.js";
import { userTimeZone } from "./comebacks.js";
import { addDays, daysBetween, describeNow } from "./time.js";

/**
 * The journal. An entry is saved with the person's words before any AI runs, then structured
 * (mood, themes, wins, struggles, threads). Threads are recurring problems, worries or hopes;
 * when a low entry touches one, a solved thread from the past is recalled ("this will pass").
 * Journal text never goes to logs: errors store a message, not the entry.
 */

export interface JournalDeps {
  db: Db;
  journaler: Journaler;
  transcriber: Transcriber | null;
  timeZone: string;
  now?: () => Date;
  /** The app shows what an entry counted, with an Undo (it sends x-lifeos-features: counts). Without it nothing is counted. */
  counts?: boolean;
}

export interface EntryInput {
  clientId: string;
  kind: "voice" | "text" | "mood";
  text?: string | null;
  mood?: number | null;
  audio?: { data: Buffer; mimeType: string } | null;
  capturedAt?: string | null;
  /** How they rated it themselves. Wins over what Magnus reads from the words. */
  energy?: number | null;
  /** Close the day after midnight is still about the day before. */
  entryDate?: string | null;
  /** Titles from the phone's calendar, for the review. */
  calendar?: string[];
  /** Written while closing the day, so the reply reviews all of it. */
  closing?: boolean;
}

export interface Entry {
  id: string;
  client_id: string;
  entry_date: string;
  kind: "voice" | "text" | "mood";
  original_text: string | null;
  transcript: string | null;
  status: "received" | "structured" | "failed";
  mood: number | null;
  energy: number | null;
  feelings: string[];
  themes: string[];
  wins: string[];
  struggles: string[];
  gratitude: string[];
  people: string[];
  summary: string | null;
  reply: string | null;
  structured: EntryMeta | null;
  edited_at: string | null;
  captured_at: string;
}

interface EntryMeta {
  createdThreadIds: string[];
  solvedSuggestions: { id: string; title: string }[];
  recall: Recall | null;
  welcomeBack: boolean;
  /** Counting was asked for when the words were saved, so a later try at reading them counts too. */
  count?: boolean;
  /** Routines ticked, to-dos done and pages read, from the words. */
  counted?: Counted[];
}

export interface Recall {
  reflectionId: string;
  threadId: string;
  title: string;
  text: string;
  quote: string | null;
}

export interface Thread {
  id: string;
  title: string;
  kind: "problem" | "worry" | "hope";
  status: "open" | "easing" | "solved";
  first_seen: string;
  last_seen: string;
  solved_on: string | null;
  solved_entry_id: string | null;
  mentions: number;
  days: number;
}

/** What the app shows after an entry: the structured card, linked threads, and anything to say. */
export interface EntryView {
  entry: Entry;
  threads: { id: string; title: string; status: string; isNew: boolean }[];
  solvedSuggestions: { id: string; title: string }[];
  recall: Recall | null;
  welcomeBack: boolean;
  counted: Counted[];
  error?: string;
}

const STOP = new Set((
  "the and for with that this have has had was were are you your his her him she they them then than from into about " +
  "just what when where which while will would could should there their been being very really much more some also " +
  "today feel feeling felt like dont didnt cant still again need want going thing things because after before " +
  "hai hain tha thi the nahi nahin kya kyun aur bhi mein main mujhe mera meri mere hum tum aap yeh woh kuch bahut " +
  "abhi phir kar karna raha rahi rahe gaya gayi hoga hona ho ke ki ka ko se par pe toh lekin"
).split(" "));

/** Words that let SQL find related threads without a model call. Unicode-aware; keeps Devanagari and Urdu. */
export function keywordsOf(...texts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const t of texts) {
    for (const w of (t ?? "").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u)) {
      if (w.length >= 3 && !STOP.has(w)) out.add(w);
    }
  }
  return [...out].slice(0, 40);
}

const entryCols = `id, client_id, entry_date, kind, original_text, transcript, status, mood, energy, feelings, themes, wins,
  struggles, gratitude, people, summary, reply, structured, edited_at, captured_at`;

export async function getEntry(db: Db, id: string): Promise<Entry | null> {
  const [e] = await db.query<Entry>(`select ${entryCols} from journal_entries where id = $1`, [id]);
  return e ?? null;
}

export async function listEntries(db: Db, opts: { before?: string; limit?: number } = {}): Promise<Entry[]> {
  return db.query<Entry>(
    `select ${entryCols} from journal_entries where ($1::timestamptz is null or captured_at < $1::timestamptz)
     order by captured_at desc limit $2`,
    [opts.before ?? null, opts.limit ?? 50],
  );
}

async function viewOf(db: Db, entry: Entry): Promise<EntryView> {
  const meta = entry.structured;
  const threads = await db.query<{ id: string; title: string; status: string }>(
    `select t.id, t.title, t.status from journal_mentions m join journal_threads t on t.id = m.thread_id
     where m.entry_id = $1 order by m.created_at`,
    [entry.id],
  );
  return {
    entry,
    threads: threads.map((t) => ({ ...t, isNew: !!meta?.createdThreadIds.includes(t.id) })),
    solvedSuggestions: meta?.solvedSuggestions ?? [],
    recall: meta?.recall ?? null,
    welcomeBack: meta?.welcomeBack ?? false,
    counted: meta?.counted ?? [],
  };
}

export async function createEntry(deps: JournalDeps, input: EntryInput): Promise<EntryView> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const today = input.entryDate ?? closingDay(input.capturedAt ? new Date(input.capturedAt) : now, deps.timeZone);

  let [entry] = await db.query<Entry>(`select ${entryCols} from journal_entries where client_id = $1`, [input.clientId]);
  if (entry?.status === "structured") return viewOf(db, entry);

  const [prev] = await db.query<{ entry_date: string }>(
    `select entry_date from journal_entries where client_id <> $1 order by captured_at desc limit 1`, [input.clientId],
  );
  const welcomeBack = !!prev && daysBetween(prev.entry_date, today) >= 7;
  // Writing the entry is doing it: a "Journal" routine is ticked for today, no second tap.
  if (input.kind !== "mood") await journaled(db, today, deps.timeZone, now);

  if (!entry) {
    [entry] = await db.query<Entry>(
      `insert into journal_entries (client_id, entry_date, kind, original_text, mood, captured_at, energy, structured)
       values ($1, $2, $3, $4, $5, coalesce($6::timestamptz, now()), $7, $8::jsonb) returning ${entryCols}`,
      [input.clientId, today, input.kind, input.text?.trim() || null, input.mood ?? (input.kind === "mood" ? 0 : null),
       input.capturedAt ?? null, input.energy ?? null,
       deps.counts ? JSON.stringify({ createdThreadIds: [], solvedSuggestions: [], recall: null, welcomeBack, count: true }) : null],
    );
  }

  if (input.kind === "mood") {
    const [done] = await db.query<Entry>(
      `update journal_entries set status = 'structured', structured = $2::jsonb where id = $1 returning ${entryCols}`,
      [entry.id, JSON.stringify({ createdThreadIds: [], solvedSuggestions: [], recall: null, welcomeBack })],
    );
    return viewOf(db, done);
  }

  const fail = async (message: string): Promise<EntryView> => {
    const [e] = await db.query<Entry>(
      `update journal_entries set status = 'failed', error = $2 where id = $1 returning ${entryCols}`, [entry.id, message],
    );
    return { ...(await viewOf(db, e)), error: message };
  };

  let transcript = entry.transcript;
  if (input.audio && !transcript) {
    try {
      if (!deps.transcriber) throw new Error("Speech to text is not set up");
      const t = await deps.transcriber.transcribe(input.audio.data, input.audio.mimeType);
      transcript = t.text;
      await db.query(`update journal_entries set transcript = $2, language = $3 where id = $1`, [entry.id, t.text, t.language]);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
  }

  const words = [entry.original_text, transcript].filter(Boolean).join("\n").trim();
  if (!words) return fail("Nothing to journal");

  const kw = keywordsOf(words);
  const candidates = await db.query<{ id: string; title: string; kind: string; status: string }>(
    `select id, title, kind, status from journal_threads
     where merged_into is null and (status <> 'solved' or solved_on > $2::date - 365)
     order by cardinality(array(select unnest(keywords) intersect select unnest($1::text[]))) desc,
              (status <> 'solved') desc, last_seen desc
     limit 8`,
    [kw, today],
  );

  const facts = await dayFacts(db, today, deps.timeZone);
  const earlier = facts.entries.filter((e) => e.id !== entry.id && e.kind !== "mood" && e.summary).map((e) => e.summary!);
  // What they tapped themselves, kept through a retry.
  const own = { mood: entry.mood, energy: entry.energy };

  const count = !!entry.structured?.count;
  // Said in Chat, Magnus may have moved the book on already while answering.
  const list = count ? await countables(db, today, { tz: deps.timeZone, now }, { progress: !input.clientId.startsWith("chat-") }) : [];

  let out;
  try {
    out = await deps.journaler.structure({
      text: words, today, now: describeNow(now, deps.timeZone), candidates, facts: describeFacts(facts, input.calendar), earlier,
      closing: !!input.closing, ratedMood: own.mood, countable: list,
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  if (!out.structured) return fail(out.refused ? "Magnus could not structure this entry" : "Structuring failed");
  const s = out.structured;

  const candidateIds = new Set(candidates.map((c) => c.id));
  const final = await db.transaction(async (tx) => {
    const created: string[] = [];
    const suggestions: { id: string; title: string }[] = [];
    const touched: { id: string; title: string; status: string; sentiment: number }[] = [];
    for (const t of dedupeThreads(s.threads)) {
      const sentiment = scale(MOODS, t.feeling);
      let thread: { id: string; title: string; status: string };
      if (t.match_id && candidateIds.has(t.match_id)) {
        [thread] = await tx.query(
          `update journal_threads set last_seen = greatest(last_seen, $2::date),
             keywords = array(select distinct unnest(keywords || $3::text[])), updated_at = now()
           where id = $1 returning id, title, status`,
          [t.match_id, today, keywordsOf(t.title, t.quote).slice(0, 10)],
        );
      } else {
        [thread] = await tx.query(
          `insert into journal_threads (title, kind, keywords, first_seen, last_seen)
           values ($1, $2, $3, $4, $4) returning id, title, status`,
          [t.title, t.kind, keywordsOf(t.title, t.quote).slice(0, 12), today],
        );
        created.push(thread.id);
      }
      await tx.query(
        `insert into journal_mentions (entry_id, thread_id, sentiment, quote) values ($1, $2, $3, $4)
         on conflict (entry_id, thread_id) do update set sentiment = excluded.sentiment, quote = excluded.quote`,
        [entry.id, thread.id, sentiment, t.quote],
      );
      if (t.looks_solved && thread.status !== "solved") suggestions.push({ id: thread.id, title: thread.title });
      touched.push({ ...thread, sentiment });
    }

    const mood = own.mood ?? scale(MOODS, s.mood);
    const recall = mood <= -1 ? await recallSolved(tx, entry.id, touched, today) : null;

    await recordUsage(tx, "journal", out.model, out.usage, today);
    const meta: EntryMeta = { createdThreadIds: created, solvedSuggestions: suggestions, recall, welcomeBack };
    const [e] = await tx.query<Entry>(
      `update journal_entries set status = 'structured', error = null, mood = $2, energy = $3, feelings = $4, themes = $5,
         wins = $6, struggles = $7, gratitude = $8, people = $9, summary = $10, reply = $11, structured = $12::jsonb,
         model = $13, usage = $14::jsonb
       where id = $1 returning ${entryCols}`,
      [entry.id, mood, own.energy ?? scale(ENERGIES, s.energy), s.feelings, s.themes.map((x) => x.toLowerCase()), s.wins, s.struggles,
       s.gratitude, s.people, s.summary, s.reply, JSON.stringify(meta), out.model ?? null,
       out.usage ? JSON.stringify(out.usage) : null],
    );
    return e;
  });
  const picks = sure(s.did ?? [], list, words);
  if (!picks.length) return viewOf(db, final);
  try {
    return viewOf(db, await db.transaction(async (tx) => {
      const counted = await applyCounts(tx, picks, today, { tz: deps.timeZone, now });
      return setCounted(tx, final.id, counted);
    }));
  } catch (err) {
    // The entry is safe either way; nothing is half counted.
    console.error("journal counting failed", err instanceof Error ? err.message : "");
    return viewOf(db, final);
  }
}

async function setCounted(db: Db, entryId: string, counted: Counted[]): Promise<Entry> {
  const [e] = await db.query<Entry>(
    `update journal_entries set structured = coalesce(structured, '{}'::jsonb) || $2::jsonb where id = $1 returning ${entryCols}`,
    [entryId, JSON.stringify({ counted })],
  );
  return e!;
}

/** Undo under "Counted": one thing, or all of them when no id is given. The entry itself stays. */
export async function uncount(db: Db, entryId: string, countId: string | null, ctx: { tz: string; now: Date }): Promise<EntryView | null> {
  return db.transaction(async (tx) => {
    // Locked, so two taps in a row take it back once.
    await tx.query(`select 1 from journal_entries where id = $1 for update`, [entryId]);
    const entry = await getEntry(tx, entryId);
    if (!entry) return null;
    const counted = entry.structured?.counted ?? [];
    for (const c of counted) {
      if (c.undone || (countId && c.id !== countId)) continue;
      await takeBack(tx, c, ctx);
      c.undone = true;
    }
    return viewOf(tx, await setCounted(tx, entryId, counted));
  });
}

function dedupeThreads(threads: Structured["threads"]) {
  const seen = new Set<string>();
  return threads.filter((t) => {
    const key = t.match_id ?? `new:${t.title.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * "This will pass": when an entry is low about an open thread, find a solved thread from the
 * past (sharing words first, else the most recent solved problem) and say how it ended, in the
 * person's own words. Code only, no model call. The same solved thread is not recalled twice in a week.
 */
async function recallSolved(
  db: Db, entryId: string, touched: { id: string; status: string; sentiment: number }[], today: string,
): Promise<Recall | null> {
  const low = touched.filter((t) => t.status !== "solved" && t.sentiment <= -1);
  if (!low.length && touched.length) return null;
  const lowIds = low.map((t) => t.id);
  const [past] = await db.query<{ id: string; title: string; first_seen: string; solved_on: string }>(
    `with kw as (select coalesce(array_agg(distinct k), '{}') as k from journal_threads, unnest(keywords) k where id = any($1::uuid[]))
     select t.id, t.title, t.first_seen, t.solved_on from journal_threads t, kw
     where t.status = 'solved' and t.merged_into is null and t.kind in ('problem', 'worry') and t.solved_on is not null
       and t.solved_on > $2::date - 730 and not (t.id = any($1::uuid[]))
       and not exists (select 1 from journal_reflections r where r.thread_id = t.id and r.kind = 'this_will_pass'
                       and r.created_at > now() - interval '7 days')
     order by cardinality(array(select unnest(t.keywords) intersect select unnest(kw.k))) desc, t.solved_on desc
     limit 1`,
    [lowIds, today],
  );
  if (!past) return null;
  const [q] = await db.query<{ quote: string | null }>(
    `select m.quote from journal_mentions m join journal_entries e on e.id = m.entry_id
     where m.thread_id = $1 and m.quote is not null order by m.sentiment asc, e.captured_at asc limit 1`,
    [past.id],
  );
  const days = Math.max(1, daysBetween(past.first_seen, past.solved_on));
  const text = `"${past.title}" felt like this too, back in ${monthName(past.first_seen)}. You got through it in ${days} day${days === 1 ? "" : "s"}.`;
  const [r] = await db.query<{ id: string }>(
    `insert into journal_reflections (kind, text, entry_id, thread_id, shown_at) values ('this_will_pass', $1, $2, $3, now())
     returning id`,
    [text, entryId, past.id],
  );
  return { reflectionId: r.id, threadId: past.id, title: past.title, text, quote: q?.quote ?? null };
}

const monthName = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** Undo for an entry: removes it, and any thread it started that nothing else mentions. */
export async function deleteEntry(db: Db, id: string, ctx?: { tz: string; now: Date }): Promise<boolean> {
  const entry = await getEntry(db, id);
  if (!entry) return false;
  await db.transaction(async (tx) => {
    const created = entry.structured?.createdThreadIds ?? [];
    // What it counted goes back too.
    const clock = ctx ?? { tz: await userTimeZone(tx), now: new Date() };
    for (const c of entry.structured?.counted ?? []) await takeBack(tx, c, clock);
    await tx.query(`delete from journal_entries where id = $1`, [id]);
    // A day closed with these words opens again: its review was about them.
    await tx.query(`delete from app_meta where left(key, 10) = 'day_close:' and value ->> 'entryId' = $1`, [id]);
    if (created.length) {
      await tx.query(
        `delete from journal_threads t where t.id = any($1::uuid[])
         and not exists (select 1 from journal_mentions m where m.thread_id = t.id)`,
        [created],
      );
    }
  });
  return true;
}

/**
 * Entries Claude couldn't read when they were written (it was down, or today's limit was reached): try
 * again. The phone retries its own; this covers ones written in chat and while closing the day.
 */
export async function retryUnread(deps: JournalDeps, limit = 3): Promise<number> {
  const rows = await deps.db.query<Entry>(
    `select ${entryCols} from journal_entries where status = 'failed' and kind <> 'mood'
       and coalesce(original_text, transcript) is not null and captured_at > now() - interval '3 days' order by captured_at limit $1`, [limit],
  );
  let read = 0;
  for (const e of rows) {
    const v = await createEntry(deps, { clientId: e.client_id, kind: e.kind, capturedAt: e.captured_at, entryDate: e.entry_date });
    if (v.entry.status !== "structured") continue;
    read++;
    // A day closed with these words gets its real review now.
    if (v.entry.reply) await deps.db.query(
      `update app_meta set value = value || $2::jsonb, updated_at = now() where left(key, 10) = 'day_close:' and value ->> 'entryId' = $1`,
      [e.id, JSON.stringify({ review: v.entry.reply, by: "magnus", mood: v.entry.mood })],
    );
  }
  return read;
}

export interface EntryPatch {
  mood?: number | null;
  energy?: number | null;
  feelings?: string[];
  themes?: string[];
  wins?: string[];
  struggles?: string[];
  gratitude?: string[];
  people?: string[];
  summary?: string | null;
}

export async function editEntry(db: Db, id: string, patch: EntryPatch): Promise<Entry | null> {
  const fields = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (!fields.length) return getEntry(db, id);
  const sets = fields.map(([k], i) => `${k} = $${i + 2}`).join(", ");
  const [e] = await db.query<Entry>(
    `update journal_entries set ${sets}, edited_at = now() where id = $1 returning ${entryCols}`,
    [id, ...fields.map(([k, v]) => (k === "themes" ? (v as string[]).map((x) => x.toLowerCase()) : v))],
  );
  return e ?? null;
}

const threadCols = (today: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error("Bad date");
  return threadColsSql(today);
};
const threadColsSql = (today: string) => `t.id, t.title, t.kind, t.status, t.first_seen, t.last_seen, t.solved_on, t.solved_entry_id,
  (select count(*)::int from journal_mentions m where m.thread_id = t.id) as mentions,
  (coalesce(t.solved_on, '${today}'::date) - t.first_seen)::int as days`;

export async function listThreads(db: Db, today: string): Promise<Thread[]> {
  return db.query<Thread>(
    `select ${threadCols(today)} from journal_threads t where t.merged_into is null
     order by (t.status = 'solved'), coalesce(t.solved_on, t.last_seen) desc limit 300`,
  );
}

export async function getThread(db: Db, id: string, today: string) {
  const [thread] = await db.query<Thread>(`select ${threadCols(today)} from journal_threads t where t.id = $1`, [id]);
  if (!thread) return null;
  const mentions = await db.query(
    `select e.id as entry_id, e.entry_date, e.summary, e.mood, m.sentiment, m.quote
     from journal_mentions m join journal_entries e on e.id = m.entry_id
     where m.thread_id = $1 order by e.captured_at`,
    [id],
  );
  return { thread, mentions };
}

export class ThreadError extends Error {}

export async function solveThread(db: Db, id: string, today: string, timeZone: string, entryId?: string | null) {
  return db.transaction(async (tx) => {
    const [t] = await tx.query<{ id: string; title: string; first_seen: string; status: string }>(
      `update journal_threads set status = 'solved', solved_on = $2, solved_entry_id = $3, updated_at = now()
       where id = $1 and merged_into is null returning id, title, first_seen, status`,
      [id, today, entryId ?? null],
    );
    if (!t) throw new ThreadError("Thread not found");
    if (entryId) {
      await tx.query(
        `update journal_entries set structured = jsonb_set(structured, '{solvedSuggestions}',
           coalesce((select jsonb_agg(x) from jsonb_array_elements(structured -> 'solvedSuggestions') x where x ->> 'id' <> $2), '[]'))
         where id = $1 and structured is not null`,
        [entryId, id],
      );
    }
    const days = Math.max(1, daysBetween(t.first_seen, today));
    // A quiet win for tomorrow morning, not a push now.
    await tx.query(
      `insert into journal_reflections (kind, text, thread_id, show_from)
       values ('solved_win', $1, $2, (($3::date + 1)::timestamp + interval '6 hours') at time zone $4)`,
      [`You sorted "${t.title}". It was on your mind for ${days} day${days === 1 ? "" : "s"}.`, id, today, timeZone],
    );
    return getThread(tx, id, today);
  });
}

export async function reopenThread(db: Db, id: string, today: string) {
  await db.transaction(async (tx) => {
    const [t] = await tx.query(
      `update journal_threads set status = 'open', solved_on = null, solved_entry_id = null, updated_at = now()
       where id = $1 returning id`,
      [id],
    );
    if (!t) throw new ThreadError("Thread not found");
    await tx.query(`delete from journal_reflections where thread_id = $1 and kind = 'solved_win' and shown_at is null`, [id]);
  });
  return getThread(db, id, today);
}

export async function renameThread(db: Db, id: string, title: string, today: string) {
  const [t] = await db.query(
    `update journal_threads set title = $2, keywords = array(select distinct unnest(keywords || $3::text[])), updated_at = now()
     where id = $1 returning id`,
    [id, title, keywordsOf(title)],
  );
  if (!t) throw new ThreadError("Thread not found");
  return getThread(db, id, today);
}

/** Two threads that are the same thing: mentions move to the target, the source is hidden. */
export async function mergeThreads(db: Db, sourceId: string, targetId: string, today: string) {
  if (sourceId === targetId) throw new ThreadError("Pick a different thread");
  await db.transaction(async (tx) => {
    const [src] = await tx.query<{ first_seen: string; last_seen: string; keywords: string[] }>(
      `select first_seen, last_seen, keywords from journal_threads where id = $1 and merged_into is null`, [sourceId],
    );
    if (!src) throw new ThreadError("Thread not found");
    await tx.query(
      `insert into journal_mentions (entry_id, thread_id, sentiment, quote, created_at)
       select entry_id, $2, sentiment, quote, created_at from journal_mentions where thread_id = $1
       on conflict do nothing`,
      [sourceId, targetId],
    );
    await tx.query(`delete from journal_mentions where thread_id = $1`, [sourceId]);
    const [t] = await tx.query(
      `update journal_threads set first_seen = least(first_seen, $2), last_seen = greatest(last_seen, $3),
         keywords = array(select distinct unnest(keywords || $4::text[])), updated_at = now()
       where id = $1 and merged_into is null returning id`,
      [targetId, src.first_seen, src.last_seen, src.keywords],
    );
    if (!t) throw new ThreadError("Thread not found");
    await tx.query(`update journal_threads set merged_into = $2, updated_at = now() where id = $1`, [sourceId, targetId]);
  });
  return getThread(db, targetId, today);
}

/**
 * At most one reflection at a time on Today. Once dismissed, nothing else shows for 12 hours,
 * so it never turns into a feed.
 */
export async function nextReflection(db: Db, now: Date) {
  const [recent] = await db.query(
    `select 1 from journal_reflections where dismissed_at > $1::timestamptz - interval '12 hours'
     and kind <> 'this_will_pass' limit 1`,
    [now.toISOString()],
  );
  if (recent) return null;
  const [r] = await db.query<{ id: string; kind: string; text: string; thread_id: string | null; entry_id: string | null }>(
    `update journal_reflections set shown_at = coalesce(shown_at, $1::timestamptz)
     where id = (select id from journal_reflections where dismissed_at is null and show_from <= $1::timestamptz
                 and kind <> 'this_will_pass'
                 order by case kind when 'solved_win' then 0 when 'weekly' then 1 else 2 end, show_from limit 1)
     returning id, kind, text, thread_id, entry_id`,
    [now.toISOString()],
  );
  return r ?? null;
}

export async function reactReflection(db: Db, id: string, reaction: "helpful" | "not_helpful" | null) {
  const [r] = await db.query(
    `update journal_reflections set dismissed_at = now(), reaction = coalesce($2, reaction) where id = $1 returning id`,
    [id, reaction],
  );
  return !!r;
}

/** Mood strip, mood by weekday, and the themes that come with the best and lowest days. */
export async function patterns(db: Db, today: string) {
  const from = addDays(today, -89);
  const days = await db.query<{ day: string; mood: number | null; energy: number | null; entries: number }>(
    `select day, mood, energy, entries from journal_days where day between $1 and $2 order by day`, [from, today],
  );
  const weekdays = await db.query<{ dow: number; mood: number; days: number }>(
    `select extract(isodow from day)::int as dow, round(avg(mood), 2)::float as mood, count(*)::int as days
     from journal_days where day between $1 and $2 and mood is not null group by 1 order by 1`,
    [from, today],
  );
  const themes = await db.query<{ theme: string; days: number; mood: number }>(
    `select theme, count(distinct entry_date)::int as days, round(avg(mood)::numeric, 2)::float as mood
     from journal_entries, unnest(themes) theme
     where entry_date between $1 and $2 and mood is not null
     group by theme having count(distinct entry_date) >= 2 order by mood desc`,
    [from, today],
  );
  const [threads] = await db.query<{ open: number; solved: number; avg_days: number | null }>(
    `select count(*) filter (where status <> 'solved')::int as open, count(*) filter (where status = 'solved')::int as solved,
       round(avg(solved_on - first_seen) filter (where status = 'solved'), 1)::float as avg_days
     from journal_threads where merged_into is null`,
  );
  const [weekly] = await db.query<{ text: string; created_at: string }>(
    `select text, created_at from journal_reflections where kind = 'weekly' order by created_at desc limit 1`,
  );
  return {
    days, weekdays,
    best: themes.filter((t) => t.mood > 0).slice(0, 4),
    low: themes.filter((t) => t.mood < 0).reverse().slice(0, 4),
    threads, weekly: weekly ?? null,
  };
}

/** Today's mood, for matching Magnus's tone in capture replies. */
export async function todayMood(db: Db, today: string): Promise<string | null> {
  const [d] = await db.query<{ mood: number | null }>(`select mood from journal_days where day = $1`, [today]);
  if (d?.mood == null) return null;
  return d.mood <= -1 ? "low" : d.mood < 0 ? "a bit low" : d.mood >= 1 ? "good" : "okay";
}

export async function exportJournal(db: Db) {
  return {
    entries: await db.query(`select * from journal_entries order by captured_at`),
    threads: await db.query(`select * from journal_threads order by created_at`),
    mentions: await db.query(`select * from journal_mentions order by created_at`),
    reflections: await db.query(`select * from journal_reflections order by created_at`),
    closedDays: (await db.query<{ value: unknown }>(`select value from app_meta where left(key, 10) = 'day_close:' order by key`)).map((r) => r.value),
    weeks: (await db.query<{ value: unknown }>(`select value from app_meta where left(key, 13) = 'journal_week:' order by key`)).map((r) => r.value),
    trips: (await db.query<{ value: unknown }>(`select value from app_meta where left(key, 13) = 'journal_trip:' order by key`)).map((r) => r.value),
  };
}

export async function deleteAllJournal(db: Db) {
  await db.transaction(async (tx) => {
    await tx.query(`delete from journal_reflections`);
    await tx.query(`delete from journal_mentions`);
    await tx.query(`delete from journal_threads`);
    await tx.query(`delete from journal_entries`);
    await tx.query(`delete from app_meta where left(key, 10) = 'day_close:' or left(key, 13) in ('journal_week:', 'journal_trip:')`);
  });
}
