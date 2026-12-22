import * as Location from "expo-location";
import { getKv, setKv } from "./db";
import { savedPlaces } from "./places";
import { labelFor, learnedPlaces, placeLabel, type Sample } from "./placeGuess";
import type { WhatNowSignals } from "./types";

/**
 * What the phone can tell What now without asking anything: where you are (as a label only, never
 * coordinates) and how much battery is left. Everything here stays on the phone except the label.
 *
 * Home and work are learned from where the phone is when What now is opened: late at night is home,
 * weekday working hours away from home is work. The samples stay on this phone (last 60).
 */

export interface SignalSettings { place: boolean; battery: boolean }
const DEFAULTS: SignalSettings = { place: true, battery: true };
export const signalSettings = (): SignalSettings => ({ ...DEFAULTS, ...(getKv<Partial<SignalSettings>>("whatnow.signals") ?? {}) });
export const setSignalSettings = (s: SignalSettings) => setKv("whatnow.signals", s);

const SAMPLES = "places.samples";
const MAX_SAMPLES = 60;

async function placeNow(now: Date): Promise<string | null> {
  // Never asks for permission here; place reminders in Settings do that.
  const perm = await Location.getForegroundPermissionsAsync().catch(() => null);
  if (!perm?.granted) return null;
  const pos = await Location.getLastKnownPositionAsync({ maxAge: 15 * 60_000 }).catch(() => null);
  if (!pos) return null;
  const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
  const samples = [...(getKv<Sample[]>(SAMPLES) ?? []), { ...here, hour: now.getHours(), weekday: now.getDay() }].slice(-MAX_SAMPLES);
  setKv(SAMPLES, samples);
  // Pins ("Car parking") aren't where you are for What now; named places and home/work are.
  const named = savedPlaces().filter((p) => p.kind !== "pin");
  const learned = learnedPlaces(samples).filter((l) => !named.some((p) => placeLabel(p.name) === l.name));
  return labelFor(here, [...named, ...learned]);
}

/** Battery from expo-battery when this build has it; older builds just don't send it. */
async function batteryNow(): Promise<number | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Battery = require("expo-battery") as typeof import("expo-battery");
    const level = await Battery.getBatteryLevelAsync();
    return level >= 0 ? level : null;
  } catch {
    return null;
  }
}

/** The phone's side of "what's going on right now", quickly (never waits on a GPS fix). */
export async function readSignals(now = new Date()): Promise<WhatNowSignals> {
  const s = signalSettings();
  const [place, battery] = await Promise.all([
    s.place ? placeNow(now).catch(() => null) : Promise.resolve(null),
    s.battery ? batteryNow() : Promise.resolve(null),
  ]);
  return { place, battery };
}

export function forgetPlaceSamples() {
  setKv(SAMPLES, []);
}
