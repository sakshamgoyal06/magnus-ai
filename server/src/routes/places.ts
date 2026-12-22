import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "../db/db.js";
import {
  dayStops, deletePlace, distanceM, getPlace, linkItemPlace, listPlaces, planDayRoute, restorePlace, savePlace, updatePlace,
  type LatLng, type PlaceFinder, type RouteStopInput,
} from "../domain/places.js";
import { recordUsage } from "../domain/usage.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

export interface PlaceRouteDeps {
  db: Db;
  finder: PlaceFinder | null;
  today: () => string;
  tz: () => string;
  now: () => Date;
  limit: (kind: "placeSearches" | "routes") => Promise<void>;
}

const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);
const Point = z.object({ lat, lng });
const uuid = z.string().uuid();

const NewPlaceBody = z.object({
  name: z.string().min(1).max(120),
  lat, lng,
  kind: z.enum(["pin", "place", "home", "work"]).optional(),
  source: z.enum(["pin", "search", "map", "phone", "manual"]).default("map"),
  address: z.string().max(300).nullish(),
  googlePlaceId: z.string().max(300).nullish(),
  mapsUrl: z.string().max(1000).nullish(),
  radius: z.number().int().min(50).max(2000).nullish(),
  note: z.string().max(300).nullish(),
  /** Point this item at the place too (the "Is it this one?" pick, or Use this place from the map). */
  itemId: uuid.nullish(),
});

/** Saved places, map search, items' places and the day route. */
export function placeRoutes(r: Router, h: Handler, { db, finder, today, tz, now, limit }: PlaceRouteDeps) {
  r.get("/places", h(async (_req, res) => {
    res.json({ places: await listPlaces(db), search: !!finder });
  }));

  r.post("/places", h(async (req, res) => {
    const b = NewPlaceBody.parse(req.body);
    const out = await db.transaction(async (tx) => {
      const saved = await savePlace(tx, {
        name: b.name, lat: b.lat, lng: b.lng, kind: b.kind, source: b.source, address: b.address, googlePlaceId: b.googlePlaceId,
        mapsUrl: b.mapsUrl, radius: b.radius, note: b.note,
      });
      const item = b.itemId ? await linkItemPlace(tx, b.itemId, saved.place.id) : null;
      return { ...saved, item };
    });
    res.json({ place: out.place, created: out.created, item: out.item });
  }));

  // Place reminders named on the phone before places lived here: sent once, kept once.
  r.post("/places/import", h(async (req, res) => {
    const b = z.object({
      places: z.array(z.object({ name: z.string().min(1).max(120), lat, lng, radius: z.number().int().min(50).max(2000).nullish() })).max(50),
    }).parse(req.body);
    const have = await listPlaces(db);
    const added = [];
    for (const p of b.places) {
      const same = have.find((x) => x.name.toLowerCase() === p.name.trim().toLowerCase() && distanceM(x, p) < 300);
      if (same) continue;
      added.push((await savePlace(db, { name: p.name, lat: p.lat, lng: p.lng, radius: p.radius ?? 150, source: "phone", kind: "place" })).place);
    }
    res.json({ added, places: await listPlaces(db) });
  }));

  r.patch("/places/:id", h(async (req, res) => {
    const b = z.object({
      name: z.string().min(1).max(120).optional(), radius: z.number().int().min(50).max(2000).optional(), note: z.string().max(300).nullish(),
      lat: lat.optional(), lng: lng.optional(), kind: z.enum(["pin", "place", "home", "work"]).optional(),
    }).parse(req.body);
    const place = await updatePlace(db, String(req.params.id), { ...b, note: b.note === undefined ? undefined : b.note });
    if (!place) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ place });
  }));

  r.delete("/places/:id", h(async (req, res) => {
    const out = await deletePlace(db, String(req.params.id));
    if (!out) { res.status(404).json({ error: "Not found" }); return; }
    res.json(out);
  }));

  r.post("/places/:id/restore", h(async (req, res) => {
    const b = z.object({ itemIds: z.array(uuid).max(500).default([]) }).parse(req.body ?? {});
    const place = await restorePlace(db, String(req.params.id), b.itemIds);
    if (!place) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ place });
  }));

  // The map picker's search box. Biased to where they are, never restricted to it.
  r.get("/places/search", h(async (req, res) => {
    const q = z.object({
      q: z.string().min(1).max(200), lat: z.coerce.number().min(-90).max(90).optional(), lng: z.coerce.number().min(-180).max(180).optional(),
      limit: z.coerce.number().int().min(1).max(10).default(6),
    }).parse(req.query);
    if (!finder) { res.status(503).json({ error: "Map search isn't set up yet." }); return; }
    await limit("placeSearches");
    const near = q.lat != null && q.lng != null ? { lat: q.lat, lng: q.lng } : null;
    const results = await finder.search(q.q, near, q.limit);
    await recordUsage(db, "place_search", "google-places", { input: 1, output: 0 }, today());
    res.json({ results });
  }));

  r.post("/items/:id/place", h(async (req, res) => {
    const b = z.object({ placeId: uuid.nullable() }).parse(req.body);
    const item = await linkItemPlace(db, String(req.params.id), b.placeId);
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    res.json(item);
  }));

  // The day's route: today's things with places (and calendar events with an address), in a sensible order.
  r.post("/places/route", h(async (req, res) => {
    const b = z.object({
      origin: Point,
      mode: z.enum(["drive", "two_wheeler", "walk"]).default("drive"),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      include: z.array(uuid).max(20).default([]),
      skip: z.array(z.string().max(60)).max(40).default([]),
      calendar: z.array(z.object({
        title: z.string().max(300), start: z.string().max(40), end: z.string().max(40).nullish(), location: z.string().max(300),
      })).max(20).default([]),
    }).parse(req.body);
    const day = b.day ?? today();
    const stops = (await dayStops(db, day, tz(), b.include)).filter((s) => !b.skip.includes(s.key));
    const unplaced: string[] = [];
    // Calendar events with an address: a saved place with that name, else one map lookup each (at most 5).
    if (b.calendar.length) {
      const saved = await listPlaces(db);
      let looked = 0;
      for (const [i, e] of b.calendar.entries()) {
        const key = `cal:${i}`;
        if (b.skip.includes(key)) continue;
        const loc = e.location.trim().toLowerCase();
        const known = saved.find((p) => p.name.toLowerCase() === loc || (p.address && loc.length > 6 && p.address.toLowerCase().includes(loc)));
        let point: { lat: number; lng: number; name: string; googlePlaceId: string | null } | null = known
          ? { lat: known.lat, lng: known.lng, name: known.name, googlePlaceId: known.google_place_id } : null;
        if (!point && finder && looked < 5) {
          looked++;
          try {
            await limit("placeSearches");
            const [hit] = await finder.search(e.location, b.origin, 1);
            await recordUsage(db, "place_search", "google-places", { input: 1, output: 0 }, today());
            if (hit) point = { lat: hit.lat, lng: hit.lng, name: hit.name, googlePlaceId: hit.googlePlaceId };
          } catch { /* the event just stays off the map */ }
        }
        if (!point) { unplaced.push(e.title); continue; }
        const stay = e.end ? Math.max(10, Math.round((Date.parse(e.end) - Date.parse(e.start)) / 60_000)) : 60;
        stops.push({ key, title: e.title, placeName: point.name, lat: point.lat, lng: point.lng, at: e.start, googlePlaceId: point.googlePlaceId, stayMin: stay } satisfies RouteStopInput);
      }
    }
    if (!stops.length) { res.json({ route: null, unplaced }); return; }
    if (finder) await limit("routes");
    const route = await planDayRoute(finder, b.origin as LatLng, stops, b.mode, now());
    if (finder && !route.estimated) await recordUsage(db, "route", "google-routes", { input: 1, output: 0 }, today());
    res.json({ route, unplaced });
  }));

  r.get("/places/:id", h(async (req, res) => {
    const place = await getPlace(db, String(req.params.id));
    if (!place) { res.status(404).json({ error: "Not found" }); return; }
    const items = await db.query(`select * from items where place_id = $1 and deleted_at is null order by updated_at desc limit 50`, [place.id]);
    res.json({ place, items });
  }));
}
