import * as Calendar from "expo-calendar";
import { getKv, setKv } from "./db";
import type { Span } from "./logic";

/** Phone calendars (the Google account on the phone syncs into these), read-only. No OAuth needed. */
export async function calendarAllowed(): Promise<boolean> {
  try { return (await Calendar.getCalendarPermissions()).granted; } catch { return false; }
}
export async function askCalendar(): Promise<boolean> {
  try { return (await Calendar.requestCalendarPermissions()).granted; } catch { return false; }
}

export interface CalInfo { id: string; title: string; account: string; color: string }
export async function listCalendars(): Promise<CalInfo[]> {
  const cals = await Calendar.getCalendars();
  return cals.map((c) => ({ id: c.id, title: c.title, account: c.source?.name ?? "", color: c.color ?? "#888" }));
}

/** Which calendars to show; null means all. */
export const chosenCalendars = () => getKv<string[]>("calendars.chosen");
export const setChosenCalendars = (ids: string[] | null) => setKv("calendars.chosen", ids);

export interface CalEvent extends Span { location: string | null; color: string; calendar: string }

export const eventsBetween = async (start: Date, end: Date): Promise<CalEvent[]> => (await readEvents(start, end)) ?? [];

/** The same, but null when there is no calendar to read (no access, or none chosen), which is not the same as a free one. */
export async function readEvents(start: Date, end: Date): Promise<CalEvent[] | null> {
  if (!(await calendarAllowed())) return null;
  const cals = await Calendar.getCalendars();
  const chosen = chosenCalendars();
  const use = chosen ? cals.filter((c) => chosen.includes(c.id)) : cals;
  if (!use.length) return null;
  const colors = new Map(cals.map((c) => [c.id, c.color ?? "#888"]));
  const names = new Map(cals.map((c) => [c.id, c.title]));
  const evs = await Calendar.listEvents(use, start, end);
  return evs
    .map((e) => ({
      id: e.id, title: e.title || "(no title)", start: new Date(e.startDate), end: new Date(e.endDate), allDay: !!e.allDay,
      location: e.location ?? null, color: colors.get(e.calendarId) ?? "#888", calendar: names.get(e.calendarId) ?? "",
    }))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

export async function todaysEvents(now = new Date()): Promise<CalEvent[]> {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  return eventsBetween(start, end);
}
