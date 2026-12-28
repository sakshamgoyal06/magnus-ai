import { emit } from "./bus";
import { syncPings } from "./comebacks";
import { syncEvening } from "./day";
import { refreshItems } from "./sync";

/** A mode started or ended: the phone's reminders, pings and evening nudge follow it straight away. */
export async function followMode(): Promise<void> {
  emit("today", "items", "rhythm", "week");
  await Promise.all([refreshItems(), syncPings(), syncEvening()].map((p) => p.catch(() => {})));
}
