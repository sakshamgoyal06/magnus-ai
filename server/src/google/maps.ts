import type { LatLng, PlaceFinder, PlaceHit, RouteResult, TravelMode } from "../domain/places.js";
import { distanceM } from "../domain/places.js";

/**
 * Google Maps Platform, server side: Places API (New) text search and Routes API. The key lives in
 * Railway (GOOGLE_MAPS_SERVER_KEY), never in the app or the repository.
 *
 * Cost: the field masks ask only for Text Search Pro and Compute Routes fields (no ratings or opening
 * hours, which bill at the Enterprise rate). India's free tier is 35,000 searches and 70,000 routes a month.
 */
const SEARCH_FIELDS = [
  "places.id", "places.displayName", "places.formattedAddress", "places.shortFormattedAddress",
  "places.location", "places.googleMapsUri", "places.primaryTypeDisplayName",
].join(",");
const ROUTE_FIELDS = "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.legs.duration,routes.legs.distanceMeters";
const MODE: Record<TravelMode, string> = { drive: "DRIVE", two_wheeler: "TWO_WHEELER", walk: "WALK" };

type Fetch = typeof fetch;

interface GPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  shortFormattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  googleMapsUri?: string;
  primaryTypeDisplayName?: { text?: string };
}

export class MapsError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export class GoogleMaps implements PlaceFinder {
  constructor(private key: string, private http: Fetch = fetch) {}

  async search(query: string, near: LatLng | null, limit: number): Promise<PlaceHit[]> {
    const body: Record<string, unknown> = {
      textQuery: query.slice(0, 200), pageSize: Math.min(Math.max(limit, 1), 10), languageCode: "en", regionCode: "IN",
    };
    // Near them, not only inside the circle: "Toit" still finds Toit across town.
    if (near) body.locationBias = { circle: { center: { latitude: near.lat, longitude: near.lng }, radius: 15_000 } };
    const res = await this.call("https://places.googleapis.com/v1/places:searchText", SEARCH_FIELDS, body);
    const places = ((res as { places?: GPlace[] }).places ?? []);
    return places.flatMap((p) => {
      const lat = p.location?.latitude, lng = p.location?.longitude;
      if (!p.id || lat == null || lng == null) return [];
      const hit: PlaceHit = {
        googlePlaceId: p.id, name: p.displayName?.text ?? query, address: p.shortFormattedAddress ?? p.formattedAddress ?? null,
        type: p.primaryTypeDisplayName?.text ?? null, lat, lng, mapsUrl: p.googleMapsUri ?? null,
        distanceM: near ? Math.round(distanceM(near, { lat, lng })) : null,
      };
      return [hit];
    }).slice(0, limit);
  }

  async route(points: LatLng[], mode: TravelMode): Promise<RouteResult> {
    if (points.length < 2) return { legs: [], polyline: null, durationS: 0, distanceM: 0 };
    const at = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
    const body: Record<string, unknown> = {
      origin: at(points[0]), destination: at(points[points.length - 1]), intermediates: points.slice(1, -1).map(at),
      travelMode: MODE[mode], polylineQuality: "OVERVIEW", languageCode: "en-IN", units: "METRIC",
    };
    if (mode !== "walk") body.routingPreference = "TRAFFIC_AWARE";
    const res = await this.call("https://routes.googleapis.com/directions/v2:computeRoutes", ROUTE_FIELDS, body) as {
      routes?: { duration?: string; distanceMeters?: number; polyline?: { encodedPolyline?: string }; legs?: { duration?: string; distanceMeters?: number }[] }[];
    };
    const r = res.routes?.[0];
    if (!r) throw new MapsError("No route between these places", 404);
    return {
      legs: (r.legs ?? []).map((l) => ({ durationS: secs(l.duration), distanceM: l.distanceMeters ?? 0 })),
      polyline: r.polyline?.encodedPolyline ?? null, durationS: secs(r.duration), distanceM: r.distanceMeters ?? 0,
    };
  }

  private async call(url: string, fields: string, body: unknown): Promise<unknown> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await this.http(url, {
        method: "POST", signal: ctrl.signal,
        headers: { "content-type": "application/json", "x-goog-api-key": this.key, "x-goog-fieldmask": fields },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      let json: unknown = null;
      try { json = text ? JSON.parse(text) : {}; } catch { json = null; }
      if (!res.ok) {
        const msg = (json as { error?: { message?: string } } | null)?.error?.message ?? `Google Maps error ${res.status}`;
        throw new MapsError(msg, res.status);
      }
      return json ?? {};
    } finally {
      clearTimeout(timer);
    }
  }
}

/** "1234s" → 1234 */
function secs(d: string | undefined): number {
  const n = Number((d ?? "0s").replace(/s$/, ""));
  return Number.isFinite(n) ? Math.round(n) : 0;
}
