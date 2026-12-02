import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { cachedItems, getKv, setKv } from "./db";
import { notifyNow } from "./notify";

/**
 * Place reminders: name a place once ("Home", "Office", "DMart") while standing there; any open
 * item whose place matches gets a nudge when you arrive. Geofences run on the phone.
 */
export const GEOFENCE_TASK = "lifeos-places";
export interface Place { name: string; lat: number; lng: number; radius: number }

export const savedPlaces = () => getKv<Place[]>("places") ?? [];

export async function askLocation(background: boolean): Promise<boolean> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (!fg.granted) return false;
  if (!background) return true;
  const bg = await Location.requestBackgroundPermissionsAsync();
  return bg.granted;
}

export async function addPlaceHere(name: string, radius = 150): Promise<Place> {
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  const place = { name: name.trim(), lat: pos.coords.latitude, lng: pos.coords.longitude, radius };
  const rest = savedPlaces().filter((p) => p.name.toLowerCase() !== place.name.toLowerCase());
  setKv("places", [...rest, place]);
  await syncGeofences();
  return place;
}

export async function removePlace(name: string) {
  setKv("places", savedPlaces().filter((p) => p.name !== name));
  await syncGeofences();
}

const norm = (s: string) => s.trim().toLowerCase();
export function itemsForPlace(name: string) {
  return cachedItems().filter((i) => i.place && norm(i.place).includes(norm(name)) && ["active", "doing"].includes(i.status));
}

/** Only watch places that have something waiting there. */
export async function syncGeofences() {
  try {
    const bg = await Location.getBackgroundPermissionsAsync();
    const regions = savedPlaces().filter((p) => itemsForPlace(p.name).length)
      .map((p) => ({ identifier: p.name, latitude: p.lat, longitude: p.lng, radius: p.radius, notifyOnEnter: true, notifyOnExit: false }));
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
  const name = data.region.identifier ?? "";
  const items = itemsForPlace(name);
  if (!items.length) return;
  const last = getKv<Record<string, number>>("places.lastNudge") ?? {};
  if (Date.now() - (last[name] ?? 0) < 2 * 60 * 60_000) return; // at most once every 2 hours per place
  setKv("places.lastNudge", { ...last, [name]: Date.now() });
  const titles = items.slice(0, 4).map((i) => i.title).join(", ");
  await notifyNow(`At ${name}`, items.length > 4 ? `${titles} and ${items.length - 4} more` : titles, "lifeos://today");
});
