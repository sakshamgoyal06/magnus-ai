import { addDaysYmd, ymd } from "./logic.ts";

/** How many days of the phone's calendar go with a chat message, today included. */
export const AHEAD_DAYS = 15;
const MAX_EVENTS = 80;

interface Ev { title: string; start: Date; end: Date; allDay?: boolean }
export interface SentEvent { title: string; start: string; end: string; allDay: boolean }

const send = (e: Ev): SentEvent => ({ title: e.title.slice(0, 200), start: e.start.toISOString(), end: e.end.toISOString(), allDay: !!e.allDay });

/**
 * What a chat message carries from the phone's calendar: today's events for a day plan, and the coming
 * two weeks. `through` is the last day read in full, so a very full calendar never makes a cut-off day
 * look free. `events` null means the calendar couldn't be read: then nothing is said about it.
 */
export function calendarToSend(events: Ev[] | null, now: Date): { calendar: SentEvent[]; ahead: { through: string; events: SentEvent[] } | null } {
  if (!events) return { calendar: [], ahead: null };
  const sorted = [...events].sort((a, b) => a.start.getTime() - b.start.getTime());
  const midnight = new Date(now); midnight.setHours(24, 0, 0, 0);
  const calendar = sorted.filter((e) => e.start < midnight).slice(0, 40).map(send);
  const cut = sorted[MAX_EVENTS];
  const through = cut ? addDaysYmd(ymd(cut.start), -1) : addDaysYmd(ymd(now), AHEAD_DAYS - 1);
  return { calendar, ahead: through < ymd(now) ? null : { through, events: sorted.slice(0, MAX_EVENTS).map(send) } };
}
