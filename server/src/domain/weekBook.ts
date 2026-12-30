import { randomUUID } from "node:crypto";
import type { Journaler, WeekInput } from "../ai/journal.js";
import type { Db } from "../db/db.js";
import { LINK_SECONDS } from "./board.js";
import type { PhotoStore } from "./boardPhotos.js";
import { zonedInstant } from "./comebacks.js";
import type { Counted } from "./counting.js";
import { closingDay, DAY_TURNS } from "./dayReview.js";
import { patterns } from "./journal.js";
import { pathsReady } from "./path.js";
import { listPeople } from "./people.js";
import { begunTrips } from "./trips.js";
import { addDays, daysBetween } from "./time.js";
import { PILLARS, type Pillar } from "./types.js";
import { recordUsage } from "./usage.js";

/**
 * What they wrote, given back: a week, or a trip, as one page. Their own best lines, their photos, who they
 * were with and what moved. Code gathers all of it when the page opens. Claude is asked once a week, after
 * Sunday is closed, for a short note, which lines to show, and whether they were away somewhere.
 *
 * Kept in app_meta (journal_week:<sunday>, journal_trip:<id>), so there is no table to add. Lines from a low
 * day are never picked: heavy things are theirs to go back to, not something to be shown again.
 */

export interface BookLine { day: string; text: string; entryId: string | null; itemId: string | null }
export interface BookPhoto { itemId: string; path: string; link: string; day: string; title: string | null }
/** One thing that moved. `goalId` is set for a goal's steps, `days` (when it was ticked) for a plain routine. */
export interface MovedThing { title: string; line: string | null; itemId: string | null; goalId?: string | null; days?: string[] }
/** `rest` is what didn't fit in `things`, and `more` how many that is: apps before Jan 2027 only show the number. */
export interface Moved { pillar: Pillar | null; things: MovedThing[]; more: number; rest?: MovedThing[] }
export interface Book {
  from: string; to: string;
  /** Magnus's short note; null until the week is over, or when there was nothing worth saying. */
  note: string | null;
  days: { day: string; mood: number | null; wrote: boolean }[];
  lines: BookLine[]; photos: BookPhoto[];
  people: { name: string; personId: string | null; days: number }[];
  moved: Moved[];
}
export interface Trip { id: string; title: string; from: string; to: string; by: "you" | "magnus" | "mode" }
interface StoredTrip extends Trip { hidden?: boolean }
interface StoredWeek { from: string; to: string; note: string | null; lines: BookLine[]; writtenAt: string }

const WEEK_KEY = "journal_week:";
const TRIP_KEY = "journal_trip:";
export const MAX_TRIP_DAYS = 60;

export class BookError extends Error {}

const save = (db: Db, key: string, value: unknown) => db.query(
  `insert into app_meta (key, value) values ($1, $2::jsonb) on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`,
  [key, JSON.stringify(value)],
);
const under = async <T>(db: Db, prefix: string) =>
  (await db.query<{ value: T }>(`select value from app_meta where left(key, ${prefix.length}) = $1 order by key desc`, [prefix])).map((r) => r.value);

const plain = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
/** The Sunday that ends the week a day is in. */
export const sundayOf = (day: string) => addDays(day, (7 - new Date(`${day}T00:00:00Z`).getUTCDay()) % 7);

// ---------------------------------------------------------------- what the days hold

interface Written { id: string; day: string; words: string; mood: number | null; wins: string[]; gratitude: string[]; people: string[]; counted: Counted[] | null }
interface Moment { id: string; day: string; words: string | null; title: string; photos: string[] }

async function writing(db: Db, from: string, to: string, tz: string): Promise<{ entries: Written[]; moments: Moment[] }> {
  const [entries, moments] = await Promise.all([
    db.query<Written>(
      `select id, entry_date::text as day, coalesce(original_text, transcript) as words, mood, wins, gratitude, people, structured -> 'counted' as counted
       from journal_entries where entry_date between $1 and $2 and kind <> 'mood' and coalesce(original_text, transcript) is not null order by captured_at`, [from, to],
    ),
    db.query<{ id: string; created_at: string; words: string | null; title: string; photos: string[] | null }>(
      `select id, created_at, original_text as words, title, to_jsonb(items) -> 'photos' as photos from items
       where deleted_at is null and type = 'moment' and created_at >= $1 and created_at < $2 order by created_at`,
      [zonedInstant(from, DAY_TURNS, tz).toISOString(), zonedInstant(addDays(to, 1), DAY_TURNS, tz).toISOString()],
    ),
  ]);
  // The same words kept twice (said in the journal and as a moment) are one memory.
  const said = entries.map((e) => plain(e.words));
  return {
    entries,
    moments: moments.map((m) => {
      const w = m.words ? plain(m.words) : "";
      return { id: m.id, day: closingDay(new Date(m.created_at), tz), words: w && !said.some((s) => s.includes(w)) ? m.words : null, title: m.title, photos: m.photos ?? [] };
    }),
  };
}

const heavy = (e: { mood: number | null }) => e.mood != null && e.mood <= -1;

/** Before Magnus has picked: a good thing from each day, in their words. */
function plainLines(entries: Written[], moments: Moment[]): BookLine[] {
  const first = (s: string) => {
    const line = s.trim().split(/\n|(?<=[.!?।])\s+/u)[0]!.trim();
    return line.length > 180 ? `${line.slice(0, 179).trimEnd()}…` : line;
  };
  const out: BookLine[] = [];
  const days = new Set<string>();
  for (const e of entries) {
    if (heavy(e) || days.has(e.day)) continue;
    // Only words that are really theirs: what Claude wrote down as a win may be a tidied version.
    const own = [...e.gratitude, ...e.wins].find((x) => plain(x).length > 8 && plain(e.words).includes(plain(x)));
    out.push({ day: e.day, text: first(own ?? e.words), entryId: e.id, itemId: null });
    days.add(e.day);
  }
  const low = new Set(entries.filter(heavy).map((e) => e.day));
  for (const m of moments) if (m.words && !low.has(m.day)) out.push({ day: m.day, text: first(m.words), entryId: null, itemId: m.id });
  return out.sort((a, b) => a.day.localeCompare(b.day)).slice(0, 7);
}

/** Things done, routines kept and pages read, by pillar. */
async function movedIn(db: Db, from: string, to: string, tz: string, entries: Written[]): Promise<Moved[]> {
  const range = [zonedInstant(from, DAY_TURNS, tz).toISOString(), zonedInstant(addDays(to, 1), DAY_TURNS, tz).toISOString()];
  // A goal's daily step is renamed as it moves on, so the goal's own name is what says what it was.
  const paths = await pathsReady(db);
  const [routines, done] = await Promise.all([
    db.query<{ title: string; goal: string | null; goal_id: string | null; pillar: Pillar | null; item_id: string | null; days: string[] }>(
      `select r.title, ${paths ? "g.title" : "null"} as goal, ${paths ? "g.id" : "null::uuid"} as goal_id, r.pillar, r.item_id,
         array_agg(l.day::text order by l.day) as days from routine_log l join routines r on r.id = l.routine_id
       ${paths ? "left join goal_paths p on p.routine_id = r.id left join goals g on g.id = p.goal_id" : ""}
       where l.state = 'done' and l.day between $1::date and $2::date group by 1, 2, 3, 4, 5, r.id order by count(*) desc, 1`, [from, to],
    ),
    db.query<{ id: string; title: string; pillar: Pillar | null }>(
      `select id, title, pillar from items where deleted_at is null and status = 'done' and type not in ('moment', 'event')
         and completed_at >= $1 and completed_at < $2 order by completed_at`, range,
    ),
  ]);
  const by = new Map<Pillar | null, Moved["things"]>();
  const add = (pillar: Pillar | null, x: Moved["things"][number]) => by.set(pillar, [...(by.get(pillar) ?? []), x]);
  for (const r of routines) add(r.pillar, { title: r.goal ?? r.title, line: `${r.days.length} ${r.goal ? "step" : "day"}${r.days.length === 1 ? "" : "s"}`, itemId: r.item_id, ...(r.goal_id ? { goalId: r.goal_id } : { days: r.days }) });
  const finished = new Set(done.map((d) => d.id));
  const read = new Map<string, { c: Counted; n: number; unit: string }>();
  for (const c of entries.flatMap((e) => e.counted ?? [])) {
    if (c.kind !== "progress" || c.undone || !c.itemId || finished.has(c.itemId)) continue;
    const [n, ...unit] = (c.line ?? "").split(" ");
    read.set(c.itemId, { c, n: (read.get(c.itemId)?.n ?? 0) + Number(n), unit: unit.join(" ") });
  }
  // A book deleted since still counts as read, but there is no page left to open.
  const there = new Set(read.size ? (await db.query<{ id: string }>(`select id from items where deleted_at is null and id = any($1::uuid[])`, [[...read.keys()]])).map((i) => i.id) : []);
  for (const { c, n, unit } of read.values()) add(c.pillar, { title: c.title, line: `${n} ${unit}`, itemId: there.has(c.itemId!) ? c.itemId : null });
  for (const d of done) add(d.pillar, { title: d.title, line: null, itemId: d.id });
  return [...PILLARS, null].filter((p) => by.has(p)).map((pillar) => {
    const things = by.get(pillar)!;
    return { pillar, things: things.slice(0, 6), more: Math.max(0, things.length - 6), ...(things.length > 6 ? { rest: things.slice(6) } : {}) };
  });
}

/** Everyone named in an entry, or tagged on a moment or plan, with how many days they were part of. */
async function peopleIn(db: Db, from: string, to: string, tz: string, entries: Written[]): Promise<Book["people"]> {
  const [known, tagged] = await Promise.all([
    listPeople(db),
    db.query<{ person_id: string; at: string }>(
      `select ip.person_id, coalesce(i.event_start, i.created_at) as at from item_people ip join items i on i.id = ip.item_id
       where i.deleted_at is null and i.status <> 'dropped' and ip.role = 'with' and i.type in ('moment', 'event')
         and coalesce(i.event_start, i.created_at) >= $1 and coalesce(i.event_start, i.created_at) < $2`,
      [zonedInstant(from, DAY_TURNS, tz).toISOString(), zonedInstant(addDays(to, 1), DAY_TURNS, tz).toISOString()],
    ),
  ]);
  const by = new Map<string, { name: string; personId: string | null; days: Set<string> }>();
  const add = (key: string, name: string, personId: string | null, day: string) => {
    if (!by.has(key)) by.set(key, { name, personId, days: new Set() });
    by.get(key)!.days.add(day);
  };
  for (const e of entries) for (const said of e.people) {
    const want = plain(said);
    if (!want || want === "magnus") continue;
    const p = known.find((k) => plain(k.name) === want || k.aliases.some((a) => plain(a) === want) || (k.relation && plain(k.relation) === want))
      ?? known.find((k) => plain(k.name).split(" ")[0] === want);
    add(p?.id ?? want, p?.name ?? said, p?.id ?? null, e.day);
  }
  for (const x of tagged) {
    const p = known.find((k) => k.id === x.person_id);
    if (p) add(p.id, p.name, p.id, closingDay(new Date(x.at), tz));
  }
  return [...by.values()].map((p) => ({ name: p.name, personId: p.personId, days: p.days.size }))
    .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)).slice(0, 12);
}

export async function book(db: Db, from: string, to: string, ctx: { tz: string; photos: PhotoStore | null }): Promise<Book> {
  const { entries, moments } = await writing(db, from, to, ctx.tz);
  const [moods, weeks, moved, people] = await Promise.all([
    db.query<{ day: string; mood: number | null }>(`select day::text, mood::float8 as mood from journal_days where day between $1 and $2`, [from, to]),
    under<StoredWeek>(db, WEEK_KEY),
    movedIn(db, from, to, ctx.tz, entries),
    peopleIn(db, from, to, ctx.tz, entries),
  ]);
  const ids = new Set([...entries.map((e) => e.id), ...moments.map((m) => m.id)]);
  // Picked lines, minus any whose entry was deleted since. Days Magnus hasn't read yet fall back to code.
  const read = weeks.filter((w) => w.from <= to && w.to >= from);
  const picked = read.flatMap((w) => w.lines).filter((l) => l.day >= from && l.day <= to && ids.has(l.entryId ?? l.itemId ?? ""));
  const unread = (day: string) => !read.some((w) => w.lines.length && day >= w.from && day <= w.to);
  const lines = [...picked, ...plainLines(entries.filter((e) => unread(e.day)), moments.filter((m) => unread(m.day)))].sort((a, b) => a.day.localeCompare(b.day));

  const shots = moments.flatMap((m) => m.photos.map((path) => ({ itemId: m.id, path, day: m.day, title: m.words ? m.title : null }))).slice(0, 60);
  let links: Record<string, string> = {};
  if (shots.length && ctx.photos) links = await ctx.photos.sign(shots.map((s) => s.path), LINK_SECONDS).catch(() => ({}));
  const mood = new Map(moods.map((m) => [m.day, m.mood]));
  const wrote = new Set([...entries.map((e) => e.day), ...moments.map((m) => m.day)]);
  return {
    from, to, note: read.find((w) => w.from === from && w.to === to)?.note ?? null,
    days: Array.from({ length: daysBetween(from, to) + 1 }, (_, i) => addDays(from, i)).map((day) => ({ day, mood: mood.get(day) ?? null, wrote: wrote.has(day) })),
    lines, photos: shots.filter((s) => links[s.path]).map((s) => ({ ...s, link: links[s.path]! })), people, moved,
  };
}

// ---------------------------------------------------------------- the week

const closed = async (db: Db, day: string) => (await db.query(`select 1 from app_meta where key = $1`, [`day_close:${day}`])).length > 0;

/** How long after a Sunday its note may still be written: a server that was down catches up, an old week stays as it is. */
const CATCH_UP_DAYS = 3;

/** The Sunday whose week can be written now: today's once it is closed, or the last one once the day has turned. */
export async function weekToWrite(db: Db, now: Date, tz: string): Promise<string | null> {
  const day = closingDay(now, tz);
  const sunday = sundayOf(day) === day && (await closed(db, day)) ? day : addDays(sundayOf(day), -7);
  if (daysBetween(sunday, day) > CATCH_UP_DAYS) return null;
  if ((await db.query(`select 1 from app_meta where key = $1`, [WEEK_KEY + sunday])).length) return null;
  const { entries, moments } = await writing(db, addDays(sunday, -6), sunday, tz);
  // One written day isn't a week to look back on.
  return new Set([...entries.map((e) => e.day), ...moments.map((m) => m.day)]).size >= 2 ? sunday : null;
}

/** Magnus's part of the week: a note, the lines, and a trip if they were on one. False when he couldn't be reached. */
export async function writeWeek(db: Db, journaler: Journaler, sunday: string, ctx: { tz: string; now: Date }): Promise<boolean> {
  if (!journaler.weekBook) return false;
  const from = addDays(sunday, -6);
  const { entries, moments } = await writing(db, from, sunday, ctx.tz);
  const refs = new Map<string, { day: string; words: string; entryId: string | null; itemId: string | null; low: boolean }>();
  entries.forEach((e, i) => refs.set(`E${i + 1}`, { day: e.day, words: e.words, entryId: e.id, itemId: null, low: heavy(e) }));
  moments.forEach((m, i) => { if (m.words) refs.set(`M${i + 1}`, { day: m.day, words: m.words, entryId: null, itemId: m.id, low: false }); });
  const [p, moved, trips] = await Promise.all([patterns(db, sunday), movedIn(db, from, sunday, ctx.tz, entries), stored(db)]);
  const input: WeekInput = {
    from, to: sunday,
    writing: [...refs].map(([ref, w]) => ({ ref, day: w.day, weekday: new Date(`${w.day}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }), low: w.low, words: w.words.slice(0, 2500) })),
    moved: moved.flatMap((m) => m.things.map((x) => `${m.pillar ?? "other"}: ${x.title}${x.line ? ` (${x.line})` : ""}`)),
    themeMood: [...p.best, ...p.low],
  };
  const r = await journaler.weekBook(input);
  await recordUsage(db, "journal_week", r.model, r.usage, sunday);
  if (!r.week) return false;

  const lines: BookLine[] = [];
  for (const l of r.week.lines) {
    const w = refs.get(l.ref);
    const text = l.quote.trim();
    // Word for word from what they wrote, or it isn't shown as theirs.
    if (!w || w.low || !text || !` ${plain(w.words)} `.includes(` ${plain(text)} `) || lines.some((x) => plain(x.text) === plain(text))) continue;
    lines.push({ day: w.day, text, entryId: w.entryId, itemId: w.itemId });
  }
  const note = r.week.note?.trim() || null;
  await db.transaction(async (tx) => {
    await save(tx, WEEK_KEY + sunday, { from, to: sunday, note, lines: lines.sort((a, b) => a.day.localeCompare(b.day)).slice(0, 7), writtenAt: ctx.now.toISOString() } satisfies StoredWeek);
    if (note) await tx.query(`insert into journal_reflections (kind, text) values ('weekly', $1)`, [note]);
    const t = r.week!.trip;
    if (t) await keepTrip(tx, { place: t.place.trim(), from: t.from, to: t.to }, { from, to: sunday }, trips);
  });
  return true;
}

export interface WeekRef { from: string; to: string; /** Still going: nothing from Magnus yet. */ soFar: boolean }
export interface Shelf { latest: (WeekRef & Pick<Book, "note" | "lines" | "days" | "photos">) | null; weeks: WeekRef[]; trips: Trip[] }

/** The top of the Journal: the last finished week (this one, once Sunday is closed), the ones before, and trips. */
export async function shelf(db: Db, ctx: { tz: string; now: Date; photos: PhotoStore | null }): Promise<Shelf> {
  const day = closingDay(ctx.now, ctx.tz);
  const rows = await db.query<{ day: string }>(
    `select distinct day::text from (
       select entry_date as day from journal_entries where kind <> 'mood'
       union select ((created_at at time zone $1) - interval '4 hours')::date from items where deleted_at is null and type = 'moment') d
     where day > $2::date - 120 and day <= $2::date`, [ctx.tz, day],
  );
  const current = sundayOf(day);
  const over = current === day && (await closed(db, day));
  const weeks = [...new Set(rows.map((r) => sundayOf(r.day)))].sort().reverse()
    .map((to): WeekRef => ({ from: addDays(to, -6), to, soFar: to === current && !over }));
  const top = weeks.find((w) => !w.soFar && daysBetween(w.to, day) <= 7) ?? weeks.find((w) => w.soFar) ?? null;
  const b = top ? await book(db, top.from, top.to, ctx) : null;
  return { latest: top && b ? { ...top, note: b.note, lines: b.lines, days: b.days, photos: b.photos.slice(0, 4) } : null, weeks, trips: await listTrips(db) };
}

// ---------------------------------------------------------------- trips

const stored = (db: Db) => under<StoredTrip>(db, TRIP_KEY);

/** Trips they made, ones Magnus noticed in a week's writing, and time spent in vacation mode. Newest first. */
export async function listTrips(db: Db): Promise<Trip[]> {
  const [made, begun, modes] = await Promise.all([
    stored(db), begunTrips(db),
    db.query<{ id: string; place: string | null; from: string; to: string }>(
      // Ended early: the trip was only as long as the vacation was on.
      `select id, place, starts_on::text as from, least(ends_on, coalesce(ended_at::date, ends_on))::text as to from modes
       where kind = 'away' and starts_on <= current_date and (ended_at is null or ended_at::date > starts_on)`,
    ),
  ]);
  // One they planned with Magnus gets its page once it has begun, unless there's one for those days already.
  const kept: StoredTrip[] = [...made, ...begun.filter((b) => !made.some((t) => t.id === b.id || (t.from <= b.to && t.to >= b.from))).map((b) => ({ ...b, by: "you" as const }))];
  const known = new Set(kept.map((t) => t.id));
  const from = modes.filter((m) => m.to > m.from && !known.has(`mode-${m.id}`)
    && !kept.some((t) => t.from <= m.to && t.to >= m.from))
    .map((m): Trip => ({ id: `mode-${m.id}`, title: m.place ?? "Time away", from: m.from, to: m.to, by: "mode" }));
  return [...kept.filter((t) => !t.hidden).map(({ hidden: _, ...t }) => t), ...from].sort((a, b) => b.from.localeCompare(a.from));
}

export const getTrip = async (db: Db, id: string): Promise<Trip | null> => (await listTrips(db)).find((t) => t.id === id) ?? null;

function checkDates(from: string, to: string) {
  if (to < from) throw new BookError("The last day is before the first one");
  if (daysBetween(from, to) >= MAX_TRIP_DAYS) throw new BookError(`A trip page holds up to ${MAX_TRIP_DAYS} days`);
}

/** Make a trip page, or change its name or days. */
export async function saveTrip(db: Db, t: { id?: string; title: string; from: string; to: string }): Promise<Trip> {
  checkDates(t.from, t.to);
  if (t.id && !(await getTrip(db, t.id))) throw new BookError("That trip isn't there any more");
  const trip: Trip = { id: t.id ?? randomUUID(), title: t.title.trim(), from: t.from, to: t.to, by: "you" };
  await save(db, TRIP_KEY + trip.id, trip);
  return trip;
}

/** Only the page goes; the entries and photos stay. Remembered, so it isn't made again from the same days. */
export async function hideTrip(db: Db, id: string): Promise<boolean> {
  const t = await getTrip(db, id);
  if (t) await save(db, TRIP_KEY + id, { ...t, hidden: true });
  return !!t;
}
export async function unhideTrip(db: Db, id: string): Promise<Trip | null> {
  await db.query(`update app_meta set value = value - 'hidden', updated_at = now() where key = $1`, [TRIP_KEY + id]);
  return getTrip(db, id);
}

/** A trip Magnus read about. One that carries on from last week's gets longer; one they made or removed is left alone. */
async function keepTrip(db: Db, t: { place: string; from: string; to: string }, week: { from: string; to: string }, trips: StoredTrip[]) {
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  if (!t.place || !ymd.test(t.from) || !ymd.test(t.to)) return;
  const from = t.from < week.from ? week.from : t.from, to = t.to > week.to ? week.to : t.to;
  if (to <= from) return;
  const near = trips.find((x) => x.from <= addDays(to, 1) && x.to >= addDays(from, -1));
  if (near) {
    if (near.by !== "magnus" || near.hidden || plain(near.title) !== plain(t.place)) return;
    const wider = { ...near, from: near.from < from ? near.from : from, to: near.to > to ? near.to : to };
    if (daysBetween(wider.from, wider.to) < MAX_TRIP_DAYS) await save(db, TRIP_KEY + near.id, wider);
    return;
  }
  const away = (await listTrips(db)).some((x) => x.from <= to && x.to >= from);
  if (!away) await save(db, `${TRIP_KEY}week-${week.to}`, { id: `week-${week.to}`, title: t.place.slice(0, 80), from, to, by: "magnus" } satisfies StoredTrip);
}
