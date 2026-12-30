import type { Db } from "../db/db.js";
import { zonedInstant } from "./comebacks.js";
import { resolvePerson } from "./people.js";
import { daysBetween } from "./time.js";
import type { Item } from "./types.js";

/**
 * Trips they talk about before going. "When I go to Jaipur in February" is enough to keep one; the days, who's
 * going and the plans are filled in when they say more. Things to do there hang on the trip and move with it.
 * (Pages about trips that already happened are in weekBook.ts; a trip here becomes one once it has begun.)
 */
export interface Trip {
  id: string; place: string; starts_on: string | null; ends_on: string | null; month: string | null;
  people: string[]; note: string | null; deleted_at: string | null; created_at: string; updated_at: string;
}
export interface TripView extends Omit<Trip, "people"> { people: { id: string; name: string }[]; items: { id: string; title: string; status: string }[] }

export const MAX_TRIP_DAYS = 60;
export class TripError extends Error {}

let ready = false; // once it's there it stays there, so ask until the first yes
/** False until learn.sql has been run on this database. */
export async function learnReady(db: Db): Promise<boolean> {
  if (ready) return true;
  const rows = await db.query(
    `select 1 from information_schema.columns where table_schema = 'public' and table_name = 'items' and column_name = 'trip_id'`,
  );
  return (ready = rows.length > 0);
}

const plain = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
/** The place without the words around it: "Jaipur trip" and "Jaipur" are the same trip. */
const placeKey = (s: string) => plain(s).replace(/\b(trip|holiday|vacation|visit|tour|the|my|our|to)\b/g, " ").replace(/\s+/g, " ").trim() || plain(s);
const mentions = (text: string, place: string) => ` ${plain(text)} `.includes(` ${placeKey(place)} `);

/** The first day it could be: what things to do there are dated to. Null when they haven't said when at all. */
export const anchorDay = (t: Pick<Trip, "starts_on" | "month">) => t.starts_on ?? (t.month ? `${t.month}-01` : null);

const COLS = `id, place, starts_on::text, ends_on::text, month, people, note, deleted_at, created_at, updated_at`;

/** Trips still to come or under way, soonest first; ones without any date last. */
export async function liveTrips(db: Db, today: string): Promise<Trip[]> {
  if (!(await learnReady(db))) return [];
  return db.query<Trip>(
    `select ${COLS} from trips where deleted_at is null
       and coalesce(ends_on, starts_on, ((month || '-01')::date + interval '1 month - 1 day')::date, $1::date) >= $1::date
     order by coalesce(starts_on, (month || '-01')::date) nulls last, created_at limit 50`,
    [today],
  );
}

export async function getTrip(db: Db, id: string): Promise<Trip | null> {
  if (!(await learnReady(db))) return null;
  const [t] = await db.query<Trip>(`select ${COLS} from trips where id = $1 and deleted_at is null`, [id]);
  return t ?? null;
}

/** Trips with names for who's going and what hangs on them. */
export async function tripViews(db: Db, trips: Trip[]): Promise<TripView[]> {
  if (!trips.length) return [];
  const [people, items] = await Promise.all([
    db.query<{ id: string; name: string }>(`select id, name from people where deleted_at is null and id = any($1::uuid[])`, [[...new Set(trips.flatMap((t) => t.people))]]),
    db.query<{ id: string; title: string; status: string; trip_id: string }>(
      `select id, title, status, trip_id from items where deleted_at is null and status <> 'dropped' and trip_id = any($1::uuid[]) order by created_at limit 300`,
      [trips.map((t) => t.id)],
    ),
  ]);
  return trips.map((t) => ({
    ...t,
    people: t.people.flatMap((id) => people.filter((p) => p.id === id)),
    items: items.filter((i) => i.trip_id === t.id).map(({ trip_id: _, ...i }) => i),
  }));
}

/** The trip these words are about, when they name its place. */
export const tripIn = (trips: Trip[], ...words: (string | null | undefined)[]): Trip | null =>
  trips.find((t) => mentions(words.filter(Boolean).join(" "), t.place)) ?? null;

export interface TripSaid {
  place: string; starts_on: string | null; ends_on: string | null; month: string | null; with: string[] | null; note: string | null;
}

/** Dates that can't be right are dropped, not saved: the card then asks for them. */
function tidyDates(s: Pick<TripSaid, "starts_on" | "ends_on" | "month">, today: string) {
  const starts = s.starts_on && (s.starts_on >= today || (s.ends_on && s.ends_on >= today)) ? s.starts_on : null;
  const ends = starts && s.ends_on && s.ends_on >= starts && daysBetween(starts, s.ends_on) < MAX_TRIP_DAYS ? s.ends_on : null;
  const month = starts ? starts.slice(0, 7) : s.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(s.month) && s.month >= today.slice(0, 7) ? s.month : null;
  return { starts, ends, month };
}

export interface TripChange { trip: Trip; before: Trip | null; createdPeople: string[]; moved: Item[]; linked: string[] }

/**
 * Keep a trip they mentioned, or add what they said to the one already kept for that place. What they said
 * before is never lost: a new note goes under the old one, and people are added.
 */
export async function noteTrip(db: Db, said: TripSaid, today: string, tz: string): Promise<TripChange | null> {
  const place = said.place.trim().slice(0, 80);
  if (!placeKey(place)) return null;
  const { starts, ends, month } = tidyDates(said, today);
  const createdPeople: string[] = [], ids: string[] = [];
  for (const name of said.with ?? []) {
    const r = await resolvePerson(db, name);
    if (r.created) createdPeople.push(r.person.id);
    ids.push(r.person.id);
  }
  const before = (await liveTrips(db, today)).find((t) => placeKey(t.place) === placeKey(place)) ?? null;
  if (!before) {
    const [trip] = await db.query<Trip>(
      `insert into trips (place, starts_on, ends_on, month, people, note) values ($1,$2,$3,$4,$5,$6) returning ${COLS}`,
      [place, starts, ends, month, [...new Set(ids)], said.note?.trim() || null],
    );
    // Things already waiting for that place join it. A wish ("Jaipur" on the travel list) isn't one of them.
    const open = await db.query<{ id: string; title: string; place: string | null; original_text: string | null }>(
      `select id, title, place, original_text from items where deleted_at is null and trip_id is null
         and status in ('active','doing','paused') and type in ('todo','reminder','shopping','follow_up') order by updated_at desc limit 500`,
    );
    const linked = open.filter((i) => mentions([i.title, i.place, i.original_text].filter(Boolean).join(" "), place)).map((i) => i.id);
    if (linked.length) await db.query(`update items set trip_id = $2, updated_at = now() where id = any($1::uuid[])`, [linked, trip!.id]);
    return { trip: trip!, before: null, createdPeople, moved: [], linked };
  }
  const note = said.note?.trim() && !before.note?.toLowerCase().includes(said.note.trim().toLowerCase())
    ? [before.note, said.note.trim()].filter(Boolean).join("\n") : before.note;
  // A new first day without a last one ends the old span; a bare month doesn't undo days they gave in it.
  const sameMonth = !starts && (!month || month === before.month);
  const dates = sameMonth ? { s: before.starts_on, e: before.ends_on, m: before.month }
    : { s: starts, e: ends ?? (starts === before.starts_on ? before.ends_on : null), m: month };
  const { trip, moved } = await writeTrip(db, before, { place: before.place, ...dates, people: [...new Set([...before.people, ...ids])], note }, tz);
  return { trip, before, createdPeople, moved, linked: [] };
}

/** Save the row, then move what was waiting for its first day to the new first day. Returns those as they were. */
async function writeTrip(
  db: Db, before: Trip, n: { place: string; s: string | null; e: string | null; m: string | null; people: string[]; note: string | null }, tz: string,
): Promise<{ trip: Trip; moved: Item[] }> {
  const [trip] = await db.query<Trip>(
    `update trips set place = $2, starts_on = $3, ends_on = $4, month = $5, people = $6, note = $7, updated_at = now() where id = $1 returning ${COLS}`,
    [before.id, n.place, n.s, n.e, n.m, n.people, n.note],
  );
  const from = anchorDay(before), to = anchorDay(trip!);
  if (from === to || !to) return { trip: trip!, moved: [] };
  // Only things dated by the trip itself: a day they chose ("book flights by Friday") stays.
  const moved = await db.query<Item>(
    `select * from items where trip_id = $1 and deleted_at is null and status in ('active','doing','paused') and type <> 'event'
       and (due_date = $2::date or ($2::date is null and due_date is null and remind_at is null))`,
    [before.id, from],
  );
  for (const i of moved) await dateItem(db, i.id, to, tz);
  return { trip: trip!, moved };
}

/** Ten in the morning on the first day: they're there, and the day is still open. */
const dateItem = async (db: Db, id: string, day: string, tz: string) => (await db.query<Item>(
  `update items set due_date = $2::date, remind_at = $3, updated_at = now() where id = $1 returning *`,
  [id, day, zonedInstant(day, "10:00", tz).toISOString()],
))[0]!;

/**
 * Hang a new thing on its trip. Something to do once they're there ("look for pottery in Jaipur") comes back on
 * the first day; while no date is known it waits for one instead of ringing on a made-up day.
 */
export async function hangOnTrip(db: Db, item: Item, trip: Trip, opts: { there: boolean; guessed: boolean; tz: string }): Promise<Item> {
  const [linked] = await db.query<Item>(`update items set trip_id = $2 where id = $1 returning *`, [item.id, trip.id]);
  if (!opts.there || !opts.guessed || item.type === "event") return linked!;
  const day = anchorDay(trip);
  if (day) return dateItem(db, item.id, day, opts.tz);
  return (await db.query<Item>(`update items set due_date = null, remind_at = null where id = $1 returning *`, [item.id]))[0]!;
}

export interface TripPatch { place?: string; startsOn?: string | null; endsOn?: string | null; month?: string | null; people?: string[]; addPerson?: string; note?: string | null }

/** What they fill in on the trip's page. */
export async function updateTrip(db: Db, id: string, p: TripPatch, tz: string): Promise<Trip | null> {
  const before = await getTrip(db, id);
  if (!before) return null;
  const s = p.startsOn !== undefined ? p.startsOn : before.starts_on;
  const e = p.endsOn !== undefined ? p.endsOn : before.ends_on;
  if (e && !s) throw new TripError("Pick the first day too");
  if (s && e && e < s) throw new TripError("The last day is before the first one");
  if (s && e && daysBetween(s, e) >= MAX_TRIP_DAYS) throw new TripError(`A trip can be up to ${MAX_TRIP_DAYS} days`);
  const people = [...(p.people ?? before.people)];
  if (p.addPerson) people.push((await resolvePerson(db, p.addPerson)).person.id);
  const { trip } = await writeTrip(db, before, {
    place: p.place?.trim() || before.place, s, e, m: s ? s.slice(0, 7) : p.month !== undefined ? p.month : before.month,
    people: [...new Set(people)], note: p.note !== undefined ? p.note?.trim() || null : before.note,
  }, tz);
  return trip;
}

/** Undo of a change made in chat: the trip as it was. */
export async function restoreTrip(db: Db, t: Trip): Promise<void> {
  await db.query(
    `update trips set place = $2, starts_on = $3, ends_on = $4, month = $5, people = $6, note = $7, deleted_at = null, updated_at = now() where id = $1`,
    [t.id, t.place, t.starts_on, t.ends_on, t.month, t.people, t.note],
  );
}

/** Not going after all. Things that hung on it stay, on their own. */
export async function deleteTrip(db: Db, id: string): Promise<boolean> {
  if (!(await learnReady(db))) return false;
  await db.query(`update items set trip_id = null where trip_id = $1`, [id]);
  return (await db.query(`update trips set deleted_at = now(), updated_at = now() where id = $1 and deleted_at is null returning id`, [id])).length > 0;
}

/** When it is, in words Magnus reads. */
function whenLine(t: Pick<Trip, "starts_on" | "ends_on" | "month">): string {
  if (t.starts_on) return t.ends_on ? `${t.starts_on} to ${t.ends_on}` : `from ${t.starts_on}, last day not said`;
  return t.month ? `sometime in ${t.month}, days not said` : "no date said";
}

/** One line per trip for Magnus: what he knows, and what he doesn't. */
export const describeTrips = (trips: TripView[]): string[] => trips.slice(0, 8).map((t) => [
  t.place, whenLine(t), t.people.length ? `with ${t.people.map((p) => p.name).join(", ")}` : "who's going not said",
  t.note ? `plans: ${t.note.replace(/\s+/g, " ").slice(0, 300)}` : null,
  t.items.length ? `to do for it: ${t.items.filter((i) => i.status !== "done").slice(0, 8).map((i) => i.title).join("; ")}` : null,
].filter(Boolean).join(" | "));

/** Trips with both days known that have begun, for the trip pages in the Journal. */
export async function begunTrips(db: Db): Promise<{ id: string; title: string; from: string; to: string }[]> {
  if (!(await learnReady(db))) return [];
  return db.query(
    `select 'plan-' || id as id, place as title, starts_on::text as "from", ends_on::text as "to" from trips
     where deleted_at is null and starts_on <= current_date and ends_on is not null`,
  );
}
