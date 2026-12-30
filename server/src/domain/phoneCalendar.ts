import { addDays, localDate } from "./time.js";

/**
 * The phone's calendar for the coming days, sent with a chat message so Magnus can answer "am I free on
 * Thursday?". It is read on the phone, used for that one answer and never stored.
 */
export interface PhoneEvent { title: string; start: string; end?: string | null; allDay?: boolean | null }
export interface CalendarAhead {
  /** The last day the phone read in full. Later days are unknown, not empty. */
  through: string;
  events: PhoneEvent[];
}

const MAX_LINES = 60;
const MAX_DAYS = 31;

/** Phones store all-day events as midnight UTC, so those are read as plain dates, whatever the time zone. */
const dayOf = (at: Date, allDay: boolean, tz: string) =>
  allDay && at.getTime() % 86_400_000 === 0 ? at.toISOString().slice(0, 10) : localDate(at, tz);

/** One line a day, only days with something on them, plus how far the phone looked. */
export function describeAhead(ahead: CalendarAhead, today: string, tz: string): string[] {
  const through = ahead.through > addDays(today, MAX_DAYS) ? addDays(today, MAX_DAYS) : ahead.through;
  if (through < today) return [];
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
  const byDay = new Map<string, { at: string; text: string }[]>();
  let lines = 0;
  let full = through;
  const events = ahead.events
    .map((e) => ({ title: e.title.replace(/\s+/g, " ").trim().slice(0, 80) || "(no title)", allDay: !!e.allDay, start: new Date(e.start), end: new Date(e.end ?? e.start) }))
    .filter((e) => !Number.isNaN(e.start.getTime()) && !Number.isNaN(e.end.getTime()))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  for (const e of events) {
    const first = dayOf(e.start, e.allDay, tz);
    // An end is the moment after: an event till midnight is not on the next day.
    const last = e.end > e.start ? (e.allDay && e.end.getTime() % 86_400_000 === 0 ? addDays(dayOf(e.end, true, tz), -1) : localDate(new Date(e.end.getTime() - 1), tz)) : first;
    if (last < today || first > through) continue;
    if (lines >= MAX_LINES) { full = addDays(first < today ? today : first, -1); break; }
    for (let d = first < today ? today : first; d <= last && d <= through; d = addDays(d, 1)) {
      const from = d === first ? clock.format(e.start) : "00:00";
      const to = d === last ? clock.format(e.end) : "24:00";
      const at = e.allDay || (from === "00:00" && to === "24:00") ? "all day" : e.end > e.start ? `${from}-${to === "00:00" ? "24:00" : to}` : from;
      byDay.set(d, [...(byDay.get(d) ?? []), { at: at === "all day" ? "" : at, text: `${at} ${e.title}` }]);
    }
    lines++;
  }
  if (full < today) return [];
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
  const name = (d: string) => weekday.format(new Date(`${d}T00:00:00Z`));
  const days = [...byDay.keys()].filter((d) => d <= full).sort();
  return [
    `Their phone calendar, today to ${name(full)}${days.length ? "" : ": nothing on it"}. A day not listed has nothing on the calendar; you can't see past ${name(full)}. Things above may be on it too. Use it when they ask when they're free or plan something; don't recite it unprompted:`,
    ...days.map((d) => `- ${name(d)}${d === today ? " (today)" : ""}: ${byDay.get(d)!.sort((a, b) => a.at.localeCompare(b.at)).map((x) => x.text).join("; ")}`),
  ];
}
