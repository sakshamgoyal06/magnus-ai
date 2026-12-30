import type { Pillar } from "./theme";

/** Your week and trip pages: what you wrote, given back. Types and words; the calls are in weekBookApi.ts. */

export interface BookLine { day: string; text: string; entryId: string | null; itemId: string | null }
export interface BookPhoto { itemId: string; path: string; link: string; day: string; title: string | null }
/** One thing that moved. `goalId` is set for a goal's steps, `days` (when it was ticked) for a plain routine. */
export interface MovedThing { title: string; line: string | null; itemId: string | null; goalId?: string | null; days?: string[] }
/** `rest` is what didn't fit in `things`, and `more` how many that is: apps before Jan 2027 only show the number. */
export interface Moved { pillar: Pillar | null; things: MovedThing[]; more: number; rest?: MovedThing[] }
export interface Book {
  from: string; to: string; note: string | null;
  days: { day: string; mood: number | null; wrote: boolean }[];
  lines: BookLine[]; photos: BookPhoto[];
  people: { name: string; personId: string | null; days: number }[];
  moved: Moved[];
}
export interface Trip { id: string; title: string; from: string; to: string; by: "you" | "magnus" | "mode" }
export interface WeekRef { from: string; to: string; soFar: boolean }
export interface Shelf { latest: (WeekRef & Pick<Book, "note" | "lines" | "days" | "photos">) | null; weeks: WeekRef[]; trips: Trip[] }

/** One thing an entry counted: a routine ticked, a to-do done, pages read. */
export interface Counted { id: string; kind: "routine" | "todo" | "progress" | "measure"; itemId: string | null; title: string; pillar: Pillar | null; line: string | null; undone?: boolean }

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const parts = (day: string) => day.split("-").map(Number) as [number, number, number];

/** "21 to 27 Dec", "28 Dec to 3 Jan". */
export function spanLabel(from: string, to: string): string {
  const [, fm, fd] = parts(from), [, tm, td] = parts(to);
  if (from === to) return `${fd} ${MONTHS[fm - 1]}`;
  return fm === tm ? `${fd} to ${td} ${MONTHS[tm - 1]}` : `${fd} ${MONTHS[fm - 1]} to ${td} ${MONTHS[tm - 1]}`;
}

const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const daysBetween = (a: string, b: string) => Math.round((at(b) - at(a)) / 86_400_000);
export const weekdayName = (day: string) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(at(day)).getUTCDay()]!;
export const weekdayInitial = (day: string) => weekdayName(day)[0]!;

/** The page that has the detail of something that moved. A plain routine has none: its days are shown in a sheet. */
export const movedPage = (x: MovedThing): `/path/${string}` | `/item/${string}` | null =>
  (x.goalId ? `/path/${x.goalId}` : x.itemId && !x.days ? `/item/${x.itemId}` : null);

/** What to call a week in a list. */
export const weekTitle = (w: WeekRef, today: string) => (w.soFar ? "This week so far" : daysBetween(w.to, today) <= 7 ? "Your week" : spanLabel(w.from, w.to));

/** "Counted: Gym, and 20 pages of Karma" as one line to read out and to show in short places. */
export function countedLine(counted: Counted[]): string {
  const names = counted.filter((c) => !c.undone).map((c) => (c.line ? `${c.line} of ${c.title}` : c.title));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Why these days can't be a trip page, or null when they can. Same limits as the server. */
export function tripProblem(t: { title: string; from: string; to: string }): string | null {
  if (!t.title.trim()) return "Give it a name, like the place.";
  if (t.to < t.from) return "The last day is before the first one.";
  if (daysBetween(t.from, t.to) >= 60) return "A trip page holds up to 60 days.";
  return null;
}
