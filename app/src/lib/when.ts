import { atTime, hhmm, snoozeTime, ymd } from "./logic.ts";
import type { Item } from "./types";

/**
 * One "when" for a thing. Items keep a day (due_date) and a moment (remind_at); setting only one of them left
 * the other behind, so the screen went on showing the old one. Every change of date goes through whenPatch,
 * which moves both.
 */
type When = Pick<Item, "due_date" | "remind_at" | "event_start" | "event_end">;
export interface WhenPatch { dueDate?: string | null; remindAt?: string | null; eventStart?: string; eventEnd?: string }

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
interface Rule { every: "day" | "weekday" | "weekend" | "week" | "month"; on?: string[] | null; day_of_month?: number | null }

/** The two quick answers, each with the exact time it will ring. */
export function quickWhens(now: Date): { label: string; at: Date }[] {
  const tonight = snoozeTime("tonight", now);
  return [
    { label: hhmm(tonight) === "20:00" ? "Tonight" : "In 1 hour", at: tonight },
    { label: "Tomorrow", at: atTime(now, "09:00", 1) },
  ];
}

/** Move a thing to `at`, or clear its date with null. An event keeps its length, and its reminder keeps its lead. */
export function whenPatch(item: When, at: Date | null, repeats = false): WhenPatch {
  if (!at) return { dueDate: null, remindAt: null };
  if (item.event_start) {
    const by = at.getTime() - Date.parse(item.event_start);
    const shift = (s: string) => new Date(Date.parse(s) + by).toISOString();
    return {
      eventStart: at.toISOString(),
      ...(item.event_end ? { eventEnd: shift(item.event_end) } : {}),
      ...(item.remind_at ? { remindAt: shift(item.remind_at) } : {}),
      ...(item.due_date ? { dueDate: ymd(at) } : {}),
    };
  }
  // A repeating thing with no due day stays without one: its reminder time alone says when it's next.
  return { remindAt: at.toISOString(), ...(repeats && !item.due_date ? {} : { dueDate: ymd(at) }) };
}

/** The same change on the phone's copy, so it shows at once and with no signal. */
export function withWhen<T extends When>(item: T, p: WhenPatch): T {
  return {
    ...item,
    ...("dueDate" in p ? { due_date: p.dueDate } : {}), ...("remindAt" in p ? { remind_at: p.remindAt } : {}),
    ...("eventStart" in p ? { event_start: p.eventStart } : {}), ...("eventEnd" in p ? { event_end: p.eventEnd } : {}),
  };
}

/** Where the date and time dialogs open: on the time it has now, or tomorrow at 9:00. */
export function pickFrom(item: When, now: Date): Date {
  const at = item.event_start ?? item.remind_at;
  const d = at ? new Date(at) : item.due_date ? new Date(`${item.due_date}T09:00:00`) : null;
  return d && d.getTime() > now.getTime() ? d : atTime(now, "09:00", 1);
}

/** Does a repeat fall on this day? If so a picked time is its new time; if not, only this once moves. */
export function repeatFallsOn(r: Rule, d: Date): boolean {
  const day = d.getDay();
  const weekend = day === 0 || day === 6;
  if (r.every === "day") return true;
  if (r.every === "weekday") return !weekend;
  if (r.every === "weekend") return weekend;
  if (r.every === "week") return (r.on ?? []).includes(DAYS[day]!);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return d.getDate() === Math.min(r.day_of_month ?? 1, last);
}

/** A new repeat starts from the day and time already set, so it never asks for the time again. */
export function repeatFrom(item: When, every: "day" | "weekday" | "weekend" | "week" | "month", now: Date) {
  const at = item.remind_at ? new Date(item.remind_at) : item.due_date ? new Date(`${item.due_date}T09:00:00`) : atTime(now, "09:00");
  return {
    every, time: hhmm(at),
    ...(every === "week" ? { on: [DAYS[at.getDay()]!] } : {}),
    ...(every === "month" ? { day_of_month: at.getDate() } : {}),
  };
}
