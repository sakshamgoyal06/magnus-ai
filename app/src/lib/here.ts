import * as Location from "expo-location";

/** ~1 m is plenty; no need to send more digits than that. */
export const roundCoord = (n: number) => Math.round(n * 100_000) / 100_000;

/**
 * Where the phone is, from its last known position (never waits on GPS, never asks for permission).
 * Sent with chat messages so "this is where I parked" can pin the spot; the server keeps it only then.
 */
export async function hereNow(maxAgeMin = 10): Promise<{ lat: number; lng: number } | null> {
  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return null;
    const pos = await Location.getLastKnownPositionAsync({ maxAge: maxAgeMin * 60_000, requiredAccuracy: 200 });
    return pos ? { lat: roundCoord(pos.coords.latitude), lng: roundCoord(pos.coords.longitude) } : null;
  } catch {
    return null;
  }
}
