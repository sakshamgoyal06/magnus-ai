/**
 * Pure place logic for What now (no phone APIs, so it can be tested): learning home and work from
 * where the phone is, and turning a position into a label ("home", "work", "out").
 */
export interface KnownPlace { name: string; lat: number; lng: number; radius: number }

export interface Sample { lat: number; lng: number; hour: number; weekday: number }
const NEAR_M = 200;

export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** The middle of the biggest group of samples within 200 m of each other, if it has at least `min`. */
export function densest(points: { lat: number; lng: number }[], min = 5): { lat: number; lng: number } | null {
  let best: { lat: number; lng: number }[] = [];
  for (const p of points) {
    const near = points.filter((q) => metresBetween(p, q) <= NEAR_M);
    if (near.length > best.length) best = near;
  }
  if (best.length < min) return null;
  return { lat: best.reduce((s, p) => s + p.lat, 0) / best.length, lng: best.reduce((s, p) => s + p.lng, 0) / best.length };
}

/** Home and work, learned from the samples. */
export function learnedPlaces(samples: Sample[]): KnownPlace[] {
  const out: KnownPlace[] = [];
  const home = densest(samples.filter((s) => s.hour >= 22 || s.hour < 7));
  if (home) out.push({ name: "home", ...home, radius: NEAR_M });
  const work = densest(samples.filter((s) => s.weekday >= 1 && s.weekday <= 5 && s.hour >= 10 && s.hour < 17 && (!home || metresBetween(s, home) > 500)));
  if (work) out.push({ name: "work", ...work, radius: NEAR_M });
  return out;
}

/** "Home", "Office", "Ghar" → home / work; any other named place keeps its name. */
export function placeLabel(name: string): string {
  const n = name.trim().toLowerCase();
  if (/\b(home|ghar|house|flat)\b/.test(n)) return "home";
  if (/\b(office|work|kaam|workplace)\b/.test(n)) return "work";
  return n;
}

export function labelFor(pos: { lat: number; lng: number }, places: KnownPlace[]): string | null {
  const hit = places
    .map((p) => ({ p, d: metresBetween(pos, p) }))
    .filter((x) => x.d <= Math.max(x.p.radius, NEAR_M))
    .sort((a, b) => a.d - b.d)[0];
  if (hit) return placeLabel(hit.p.name);
  // Away from every place we know, and we do know home: you're out.
  return places.some((p) => placeLabel(p.name) === "home") ? "out" : null;
}

