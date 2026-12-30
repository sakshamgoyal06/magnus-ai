import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { Linking } from "react-native";
import { request } from "./api";
import { emit } from "./bus";
import { cachedItems, getKv, patchCachedItem, setKv } from "./db";
import { hereNow, roundCoord } from "./here";
import { notifyNow } from "./notify";
import { saveText, withWaitingText } from "./sync";
export { hereNow };
import type { DayRoute, Item, Place, PlaceHit, TravelMode } from "./types";

/**
 * Places: points on the map behind the things you do. The server keeps the places you name or pick
 * (pins, a service center from a search); this phone keeps a copy so place reminders and the map work
 * offline. Raw location never leaves the phone, except the one position sent with a chat message,
 * which the server keeps only when the message pins a spot.
 *
 * Place reminders: any open item at a place nudges you when you arrive. Geofences run on the phone.
 */
export const GEOFENCE_TASK = "lifeos-places";

/** Places named on the phone before they lived on the server (sent up once, then cleared). */
interface LegacyPlace { name: string; lat: number; lng: number; radius: number }
const LEGACY = "places";
const CACHE = "places.server";

export const savedPlaces = (): Place[] => getKv<Place[]>(CACHE) ?? (getKv<LegacyPlace[]>(LEGACY) ?? []).map(legacyToPlace);

function legacyToPlace(p: LegacyPlace): Place {
  return {
    id: `phone:${p.name}`, name: p.name, kind: "place", source: "phone", lat: p.lat, lng: p.lng, address: null,
    google_place_id: null, maps_url: null, radius: p.radius, note: null, updated_at: "", created_at: "",
  };
}

export const placeById = (id: string | null | undefined): Place | null => (id ? savedPlaces().find((p) => p.id === id) ?? null : null);

export async function askLocation(background: boolean): Promise<boolean> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (!fg.granted) return false;
  if (!background) return true;
  const bg = await Location.requestBackgroundPermissionsAsync();
  return bg.granted;
}

/** A fresh fix, for "Pin where I am" and the map (asks for permission if needed). */
export async function fixNow(): Promise<{ lat: number; lng: number }> {
  if (!(await askLocation(false))) throw new Error("Location is off for LifeOS. Allow it in the phone's settings.");
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  return { lat: roundCoord(pos.coords.latitude), lng: roundCoord(pos.coords.longitude) };
}


// ---------- server ----------

/** Pull the places list (and send up any named on the phone before), then re-check place reminders. */
export async function syncPlaces(): Promise<Place[]> {
  const legacy = getKv<LegacyPlace[]>(LEGACY) ?? [];
  if (legacy.length) {
    await request("/v1/places/import", { method: "POST", json: { places: legacy } });
    setKv(LEGACY, []);
  }
  const { places, search } = await request<{ places: Place[]; search: boolean }>("/v1/places");
  setKv(CACHE, places.map((p) => withWaitingText(`/v1/places/${p.id}`, p)));
  setKv("places.search", search);
  emit("places");
  void syncGeofences();
  return places;
}

/** Map search works on the server (the Google key is set). */
export const canSearch = () => getKv<boolean>("places.search") ?? true;

function remember(place: Place) {
  setKv(CACHE, [place, ...savedPlaces().filter((p) => p.id !== place.id && !p.id.startsWith("phone:"))]);
  emit("places");
  void syncGeofences();
}

export interface NewPlace {
  name: string; lat: number; lng: number; source: "pin" | "search" | "map" | "phone" | "manual"; kind?: Place["kind"];
  address?: string | null; googlePlaceId?: string | null; mapsUrl?: string | null; radius?: number | null; note?: string | null;
  itemId?: string | null;
}

/** Save a place (and point an item at it). The same Google place is kept once. */
export async function savePlace(p: NewPlace): Promise<{ place: Place; item: Item | null }> {
  const out = await request<{ place: Place; created: boolean; item: Item | null }>("/v1/places", { method: "POST", json: p });
  remember(out.place);
  if (out.item) { patchCachedItem(out.item); emit("items", "today"); }
  return out;
}

export const savePick = (hit: PlaceHit, itemId: string | null) => savePlace({
  name: hit.name, lat: hit.lat, lng: hit.lng, source: "search", address: hit.address, googlePlaceId: hit.googlePlaceId,
  mapsUrl: hit.mapsUrl, itemId,
});

/** Name the place you're standing at (Places screen: Add where I am). */
export async function addPlaceHere(name: string, radius = 150): Promise<Place> {
  const here = await fixNow();
  return (await savePlace({ name: name.trim(), ...here, radius, source: "manual", kind: "place" })).place;
}

export async function editPlace(id: string, patch: { name?: string; radius?: number; note?: string | null; lat?: number; lng?: number }): Promise<Place> {
  const { place } = await request<{ place: Place }>(`/v1/places/${id}`, { method: "PATCH", json: patch });
  remember(place);
  return place;
}

/** The name and note, as they're typed: kept on the phone at once, sent when there's a signal. */
export function writePlace(id: string, patch: { name?: string; note?: string | null }) {
  setKv(CACHE, savedPlaces().map((p) => (p.id === id ? { ...p, ...patch } : p)));
  return saveText(`/v1/places/${id}`, patch);
}

/** Remove a place. Returns what Undo needs. */
export async function removePlace(id: string): Promise<{ place: Place; itemIds: string[] }> {
  const out = await request<{ place: Place; itemIds: string[] }>(`/v1/places/${id}`, { method: "DELETE" });
  setKv(CACHE, savedPlaces().filter((p) => p.id !== id));
  for (const item of cachedItems()) if (out.itemIds.includes(item.id)) patchCachedItem({ ...item, place_id: null });
  emit("places", "items");
  void syncGeofences();
  return out;
}

export async function restorePlace(id: string, itemIds: string[]): Promise<Place> {
  const { place } = await request<{ place: Place }>(`/v1/places/${id}/restore`, { method: "POST", json: { itemIds } });
  remember(place);
  for (const item of cachedItems()) if (itemIds.includes(item.id)) patchCachedItem({ ...item, place_id: id });
  emit("items");
  return place;
}

export async function setItemPlace(itemId: string, placeId: string | null): Promise<Item> {
  const item = await request<Item>(`/v1/items/${itemId}/place`, { method: "POST", json: { placeId } });
  patchCachedItem(item);
  emit("items", "today");
  void syncGeofences();
  return item;
}

export async function searchPlaces(q: string, near: { lat: number; lng: number } | null): Promise<PlaceHit[]> {
  const qs = new URLSearchParams({ q, ...(near ? { lat: String(near.lat), lng: String(near.lng) } : {}) });
  return (await request<{ results: PlaceHit[] }>(`/v1/places/search?${qs.toString()}`)).results;
}

export interface RouteAsk {
  origin: { lat: number; lng: number }; mode: TravelMode; skip?: string[]; include?: string[];
  calendar?: { title: string; start: string; end?: string | null; location: string }[];
}
export async function planRoute(ask: RouteAsk): Promise<{ route: DayRoute | null; unplaced: string[] }> {
  return request("/v1/places/route", { method: "POST", json: ask, timeoutMs: 30_000 });
}

// ---------- links ----------

/** Open a place in the Google Maps app (search with the place id when there is one). */
export function openInMaps(p: { lat: number; lng: number; name?: string; google_place_id?: string | null; googlePlaceId?: string | null }) {
  const id = p.google_place_id ?? p.googlePlaceId ?? null;
  const q = new URLSearchParams({ api: "1", query: id && p.name ? p.name : `${p.lat},${p.lng}` });
  if (id) q.set("query_place_id", id);
  void Linking.openURL(`https://www.google.com/maps/search/?${q.toString()}`);
}

/** Turn-by-turn from where you are to one place. */
export function directionsTo(p: { lat: number; lng: number; google_place_id?: string | null; googlePlaceId?: string | null }, mode: TravelMode = "drive") {
  const id = p.google_place_id ?? p.googlePlaceId ?? null;
  const q = new URLSearchParams({ api: "1", destination: `${p.lat},${p.lng}`, travelmode: mode === "two_wheeler" ? "two-wheeler" : mode === "walk" ? "walking" : "driving" });
  if (id) q.set("destination_place_id", id);
  void Linking.openURL(`https://www.google.com/maps/dir/?${q.toString()}`);
}

// ---------- place reminders ----------

const norm = (s: string) => s.trim().toLowerCase();
/** Open items at a place: pointed at it, or (older items) naming it in their words. */
export function itemsForPlace(place: Pick<Place, "id" | "name">) {
  return cachedItems().filter((i) => ["active", "doing"].includes(i.status)
    && (i.place_id === place.id || (!i.place_id && !!i.place && norm(i.place).includes(norm(place.name)))));
}

/** Only watch places that have something waiting there (Android allows 100; we watch at most 90). */
export async function syncGeofences() {
  try {
    const bg = await Location.getBackgroundPermissionsAsync();
    const regions = savedPlaces().filter((p) => itemsForPlace(p).length).slice(0, 90)
      .map((p) => ({ identifier: p.id, latitude: p.lat, longitude: p.lng, radius: p.radius, notifyOnEnter: true, notifyOnExit: false }));
    const running = await Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false);
    if (!bg.granted || !regions.length) {
      if (running) await Location.stopGeofencingAsync(GEOFENCE_TASK);
      return;
    }
    await Location.startGeofencingAsync(GEOFENCE_TASK, regions);
  } catch {
    // Location off or not allowed: place reminders just don't fire.
  }
}

TaskManager.defineTask<{ eventType: Location.GeofencingEventType; region: Location.LocationRegion }>(GEOFENCE_TASK, async ({ data, error }) => {
  if (error || !data || data.eventType !== Location.GeofencingEventType.Enter) return;
  const key = data.region.identifier ?? "";
  // Older builds named regions by the place's name; newer ones by its id.
  const place = savedPlaces().find((p) => p.id === key) ?? savedPlaces().find((p) => p.name === key);
  if (!place) return;
  const items = itemsForPlace(place);
  if (!items.length) return;
  const last = getKv<Record<string, number>>("places.lastNudge") ?? {};
  if (Date.now() - (last[place.id] ?? 0) < 2 * 60 * 60_000) return; // at most once every 2 hours per place
  setKv("places.lastNudge", { ...last, [place.id]: Date.now() });
  const titles = items.slice(0, 4).map((i) => i.title).join(", ");
  await notifyNow(`At ${place.name}`, items.length > 4 ? `${titles} and ${items.length - 4} more` : titles, "lifeos://today");
});
