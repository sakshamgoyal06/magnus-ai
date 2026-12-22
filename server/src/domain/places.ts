import type { Db } from "../db/db.js";
import type { Item } from "./types.js";

/**
 * Places: real points on the map. A pin is where the phone was when they said "this is where I parked";
 * a place is something picked from a map search (a service center, a restaurant). Items point at one with
 * place_id. Raw location and trails never come here: only places the person names or picks.
 */
export type PlaceKind = "pin" | "place" | "home" | "work";
export type PlaceSource = "pin" | "search" | "map" | "phone" | "manual";

export interface Place {
  id: string;
  name: string;
  kind: PlaceKind;
  source: PlaceSource;
  lat: number;
  lng: number;
  address: string | null;
  google_place_id: string | null;
  maps_url: string | null;
  radius: number;
  note: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LatLng { lat: number; lng: number }

/** One result of a map search, as the "Is it this one?" card shows it. */
export interface PlaceHit {
  googlePlaceId: string;
  name: string;
  address: string | null;
  /** "Service center", "Restaurant"... when Google says. */
  type: string | null;
  lat: number;
  lng: number;
  mapsUrl: string | null;
  /** Straight-line metres from where they are, when the phone sent a position. */
  distanceM?: number | null;
}

export interface RouteLeg { durationS: number; distanceM: number }
export interface RouteResult { legs: RouteLeg[]; polyline: string | null; durationS: number; distanceM: number }
export type TravelMode = "drive" | "two_wheeler" | "walk";

/** The map service behind search and routes: Google in production, a fake in tests. */
export interface PlaceFinder {
  search(query: string, near: LatLng | null, limit: number): Promise<PlaceHit[]>;
  route(points: LatLng[], mode: TravelMode): Promise<RouteResult>;
}

export interface NewPlace {
  name: string;
  kind?: PlaceKind;
  source: PlaceSource;
  lat: number;
  lng: number;
  address?: string | null;
  googlePlaceId?: string | null;
  mapsUrl?: string | null;
  radius?: number | null;
  note?: string | null;
}

export async function listPlaces(db: Db, opts: { limit?: number } = {}): Promise<Place[]> {
  return db.query<Place>(
    `select * from places where deleted_at is null order by updated_at desc limit $1`,
    [opts.limit ?? 300],
  );
}

export async function getPlace(db: Db, id: string): Promise<Place | null> {
  const [row] = await db.query<Place>(`select * from places where id = $1 and deleted_at is null`, [id]);
  return row ?? null;
}

/**
 * Save a place. The same Google place is kept once: picking it again returns the one already saved
 * (with a fresher name and address). A pin with the same name as an earlier pin moves that pin: "parked
 * here" today replaces yesterday's parking spot instead of piling up.
 */
export async function savePlace(db: Db, p: NewPlace): Promise<{ place: Place; created: boolean; before: Place | null }> {
  const name = p.name.trim().slice(0, 120) || "Pinned spot";
  const kind = p.kind ?? (p.source === "pin" ? "pin" : "place");
  if (p.googlePlaceId) {
    const [existing] = await db.query<Place>(
      `select * from places where google_place_id = $1 and deleted_at is null`, [p.googlePlaceId],
    );
    if (existing) {
      const [row] = await db.query<Place>(
        `update places set address = coalesce($2, address), maps_url = coalesce($3, maps_url), updated_at = now()
         where id = $1 returning *`,
        [existing.id, p.address ?? null, p.mapsUrl ?? null],
      );
      return { place: row, created: false, before: existing };
    }
  }
  if (kind === "pin") {
    const [same] = await db.query<Place>(
      `select * from places where kind = 'pin' and lower(name) = lower($1) and deleted_at is null order by updated_at desc limit 1`, [name],
    );
    if (same) {
      const [row] = await db.query<Place>(
        `update places set lat = $2, lng = $3, note = coalesce($4, note), updated_at = now() where id = $1 returning *`,
        [same.id, p.lat, p.lng, p.note ?? null],
      );
      return { place: row, created: false, before: same };
    }
  }
  const [row] = await db.query<Place>(
    `insert into places (name, kind, source, lat, lng, address, google_place_id, maps_url, radius, note)
     values ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9, 150), $10) returning *`,
    [name, kind, p.source, p.lat, p.lng, p.address ?? null, p.googlePlaceId ?? null, p.mapsUrl ?? null, p.radius ?? null, p.note ?? null],
  );
  return { place: row, created: true, before: null };
}

export interface PlacePatch { name?: string; radius?: number; note?: string | null; lat?: number; lng?: number; kind?: PlaceKind }

export async function updatePlace(db: Db, id: string, patch: PlacePatch): Promise<Place | null> {
  const cols: [keyof PlacePatch, string][] = [["name", "name"], ["radius", "radius"], ["note", "note"], ["lat", "lat"], ["lng", "lng"], ["kind", "kind"]];
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, col] of cols) {
    if (!(key in patch) || patch[key] === undefined) continue;
    params.push(key === "name" ? String(patch.name).trim().slice(0, 120) : patch[key]);
    sets.push(`${col} = $${params.length}`);
  }
  if (!sets.length) return getPlace(db, id);
  params.push(id);
  const [row] = await db.query<Place>(
    `update places set ${sets.join(", ")}, updated_at = now() where id = $${params.length} and deleted_at is null returning *`, params,
  );
  return row ?? null;
}

/** Remove a place. Items keep their words (items.place) but lose the point. Undo brings both back. */
export async function deletePlace(db: Db, id: string): Promise<{ place: Place; itemIds: string[] } | null> {
  const [row] = await db.query<Place>(`update places set deleted_at = now(), updated_at = now() where id = $1 and deleted_at is null returning *`, [id]);
  if (!row) return null;
  const items = await db.query<{ id: string }>(`update items set place_id = null, updated_at = now() where place_id = $1 returning id`, [id]);
  return { place: row, itemIds: items.map((i) => i.id) };
}

export async function restorePlace(db: Db, id: string, itemIds: string[] = []): Promise<Place | null> {
  const [row] = await db.query<Place>(`update places set deleted_at = null, updated_at = now() where id = $1 returning *`, [id]);
  if (row && itemIds.length) await db.query(`update items set place_id = $1, updated_at = now() where id = any($2::uuid[])`, [id, itemIds]);
  return row ?? null;
}

/** Point an item at a place (or at none). The item's words get the place's name when it had none. */
export async function linkItemPlace(db: Db, itemId: string, placeId: string | null): Promise<Item | null> {
  const place = placeId ? await getPlace(db, placeId) : null;
  if (placeId && !place) return null;
  const [row] = await db.query<Item>(
    `update items set place_id = $2, place = case when $2::uuid is null then place else coalesce(nullif(place, ''), $3) end, updated_at = now()
     where id = $1 and deleted_at is null returning *`,
    [itemId, place?.id ?? null, place?.name ?? null],
  );
  return row ?? null;
}

// ---------- geometry ----------

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Straight-line metres between two points. */
export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function distanceLabel(m: number): string {
  if (m < 950) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return m < 9_500 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 1000)} km`;
}

// ---------- day route ----------

export interface RouteStopInput {
  /** item id, or "cal:<n>" for a phone calendar event */
  key: string;
  title: string;
  placeName: string;
  lat: number;
  lng: number;
  /** A fixed time (an event, a reminder): the route works around it. */
  at?: string | null;
  itemId?: string | null;
  placeId?: string | null;
  googlePlaceId?: string | null;
  /** Minutes spent there. Errands default to 20, events to their length. */
  stayMin?: number | null;
}

export interface RouteStop extends RouteStopInput {
  order: number;
  arriveAt: string;
  leaveAt: string;
  travelMin: number;
  distanceM: number;
  /** Arrives after the fixed time. */
  late: boolean;
}

export interface DayRoute {
  stops: RouteStop[];
  polyline: string | null;
  totalMin: number;
  totalKm: number;
  /** For the first fixed-time stop: when to set off to make it. */
  leaveBy: string | null;
  navigateUrl: string;
  mode: TravelMode;
  /** Travel times are straight-line guesses (no map service). */
  estimated: boolean;
}

export const ERRAND_MIN = 20;

/**
 * The order to visit stops in. Fixed-time stops keep their time order; every other stop goes where it adds
 * the least distance (cheapest insertion, straight-line), starting from where they are. Cheap, decent for a
 * day of errands, and needs no paid optimisation call.
 */
export function orderStops(origin: LatLng, stops: RouteStopInput[]): RouteStopInput[] {
  const fixed = stops.filter((s) => s.at).sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
  const loose = stops.filter((s) => !s.at)
    // farthest first inserts better than input order
    .sort((a, b) => distanceM(origin, b) - distanceM(origin, a));
  const path: RouteStopInput[] = [...fixed];
  for (const s of loose) {
    let best = path.length;
    let bestCost = Infinity;
    for (let i = 0; i <= path.length; i++) {
      const prev = i === 0 ? origin : path[i - 1];
      const next = path[i];
      const cost = distanceM(prev, s) + (next ? distanceM(s, next) - distanceM(prev, next) : 0);
      if (cost < bestCost) { bestCost = cost; best = i; }
    }
    path.splice(best, 0, s);
  }
  return path;
}

/** Rough minutes for a straight-line distance when there's no map service: city speeds, roads wind. */
export function guessLeg(a: LatLng, b: LatLng, mode: TravelMode): RouteLeg {
  const road = distanceM(a, b) * 1.4;
  const speed = mode === "walk" ? 1.3 : mode === "two_wheeler" ? 6.5 : 5.5; // m/s in Indian city traffic
  return { distanceM: Math.round(road), durationS: Math.round(road / speed) };
}

/** Lay the ordered stops on a clock from now: arrive, stay, go. */
export function timeStops(start: Date, ordered: RouteStopInput[], legs: RouteLeg[]): { stops: RouteStop[]; leaveBy: string | null } {
  let t = start.getTime();
  let leaveBy: string | null = null;
  // The first fixed stop says when to set off: its time less every leg and stay before it.
  const firstFixed = ordered.findIndex((s) => s.at);
  if (firstFixed >= 0) {
    let need = 0;
    for (let i = 0; i <= firstFixed; i++) {
      need += (legs[i]?.durationS ?? 0) * 1000;
      if (i < firstFixed) need += (ordered[i].stayMin ?? ERRAND_MIN) * 60_000;
    }
    leaveBy = new Date(Date.parse(ordered[firstFixed].at!) - need).toISOString();
  }
  const stops: RouteStop[] = ordered.map((s, i) => {
    const leg = legs[i] ?? { durationS: 0, distanceM: 0 };
    let arrive = t + leg.durationS * 1000;
    let late = false;
    if (s.at) {
      const fixedAt = Date.parse(s.at);
      if (arrive > fixedAt + 5 * 60_000) late = true;
      // Early for a fixed time: you wait there.
      arrive = Math.max(arrive, fixedAt);
    }
    const stay = (s.stayMin ?? ERRAND_MIN) * 60_000;
    t = arrive + stay;
    return {
      ...s, order: i + 1, arriveAt: new Date(arrive).toISOString(), leaveAt: new Date(t).toISOString(),
      travelMin: Math.round(leg.durationS / 60), distanceM: leg.distanceM, late,
    };
  });
  return { stops, leaveBy };
}

const GMAPS_MODE: Record<TravelMode, string> = { drive: "driving", two_wheeler: "two-wheeler", walk: "walking" };

/**
 * Google Maps directions link with every stop in order (opens the Maps app on the phone, free). Maps takes
 * up to 9 stops between start and end, so a longer day is cut at the 10th stop.
 */
export function navigateUrl(origin: LatLng | null, stops: { lat: number; lng: number; googlePlaceId?: string | null; placeName?: string }[], mode: TravelMode): string {
  const shown = stops.slice(0, 10);
  const dest = shown[shown.length - 1];
  const mid = shown.slice(0, -1);
  const q = new URLSearchParams({ api: "1", travelmode: GMAPS_MODE[mode] });
  if (origin) q.set("origin", `${origin.lat},${origin.lng}`);
  if (dest) {
    q.set("destination", `${dest.lat},${dest.lng}`);
    if (dest.googlePlaceId) q.set("destination_place_id", dest.googlePlaceId);
  }
  if (mid.length) {
    q.set("waypoints", mid.map((s) => `${s.lat},${s.lng}`).join("|"));
    if (mid.every((s) => s.googlePlaceId)) q.set("waypoint_place_ids", mid.map((s) => s.googlePlaceId!).join("|"));
  }
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}

/** "Take me there" for one place. */
export function placeMapsUrl(p: { lat: number; lng: number; google_place_id?: string | null; googlePlaceId?: string | null; name?: string }): string {
  const id = p.google_place_id ?? p.googlePlaceId ?? null;
  const q = new URLSearchParams({ api: "1", query: id && p.name ? p.name : `${p.lat},${p.lng}` });
  if (id) q.set("query_place_id", id);
  return `https://www.google.com/maps/search/?${q.toString()}`;
}

export async function planDayRoute(
  finder: PlaceFinder | null, origin: LatLng, stops: RouteStopInput[], mode: TravelMode, now: Date,
): Promise<DayRoute> {
  const ordered = orderStops(origin, stops);
  const points = [origin, ...ordered];
  let legs: RouteLeg[];
  let polyline: string | null = null;
  let estimated = false;
  try {
    if (!finder) throw new Error("no map service");
    const r = await finder.route(points, mode);
    if (r.legs.length !== ordered.length) throw new Error("route legs don't match the stops");
    legs = r.legs;
    polyline = r.polyline;
  } catch {
    legs = ordered.map((s, i) => guessLeg(points[i], s, mode));
    estimated = true;
  }
  const { stops: timed, leaveBy } = timeStops(now, ordered, legs);
  const totalS = legs.reduce((n, l) => n + l.durationS, 0);
  const totalM = legs.reduce((n, l) => n + l.distanceM, 0);
  return {
    stops: timed, polyline, totalMin: Math.round(totalS / 60), totalKm: Math.round(totalM / 100) / 10, leaveBy,
    navigateUrl: navigateUrl(origin, ordered, mode), mode, estimated,
  };
}

/** Saved places for Magnus's context, one line each, nearest first when the phone sent a position. */
export function describePlaces(places: Place[], here: LatLng | null): string[] {
  const rows = here
    ? [...places].sort((a, b) => distanceM(here, a) - distanceM(here, b))
    : places;
  return rows.slice(0, 25).map((p) => {
    const away = here ? ` | ${distanceLabel(distanceM(here, p))} away` : "";
    return `${p.id} | ${p.name} | ${p.kind}${p.address ? ` | ${p.address.slice(0, 80)}` : ""}${p.note ? ` | ${p.note.slice(0, 80)}` : ""}${away} | saved ${p.updated_at.slice(0, 10)}`;
  });
}

/**
 * What's on the day's route: open items pointed at a place that are due that day (or slipped), remind on it,
 * or start on it, plus any items asked for by id. Events and timed reminders are fixed stops.
 */
export async function dayStops(db: Db, day: string, timeZone: string, include: string[] = []): Promise<RouteStopInput[]> {
  const rows = await db.query<Item & { p_name: string; p_lat: number; p_lng: number; p_gid: string | null }>(
    `select i.*, p.name as p_name, p.lat as p_lat, p.lng as p_lng, p.google_place_id as p_gid
       from items i join places p on p.id = i.place_id and p.deleted_at is null
      where i.deleted_at is null and i.status in ('active', 'doing')
        and (i.id = any($4::uuid[])
          or (i.due_date is not null and i.due_date <= $1::date and i.type not in ('event'))
          or (i.remind_at is not null and (i.remind_at at time zone $2)::date = $1::date)
          or (i.event_start is not null and (i.event_start at time zone $2)::date = $1::date))
      order by coalesce(i.event_start, i.remind_at, i.created_at) limit $3`,
    [day, timeZone, 12, include],
  );
  return rows.map((r) => {
    const at = r.type === "event" ? r.event_start : r.type === "reminder" ? r.remind_at : null;
    const stay = r.type === "event" && r.event_start && r.event_end
      ? Math.max(10, Math.round((Date.parse(r.event_end) - Date.parse(r.event_start)) / 60_000))
      : null;
    return {
      key: r.id, title: r.title, placeName: r.p_name, lat: r.p_lat, lng: r.p_lng, at, itemId: r.id, placeId: r.place_id ?? null,
      googlePlaceId: r.p_gid, stayMin: stay,
    };
  });
}
