/**
 * Routines and the shape of a normal day, as the app draws them. The server does the weighing
 * (server/src/domain/rhythm.ts). No app imports, so this tests in plain Node.
 */
export type RPillar = "health" | "wealth" | "wisdom" | "joy";
export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export type Part = "morning" | "afternoon" | "evening" | "night" | "any";
export type Priority = "must" | "should" | "nice";
export type DayState = "done" | "skipped" | "missed" | "off";
export type Level = "easy" | "full" | "over";

export const WEEK: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const WORKDAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri"];
export const LETTER: Record<Weekday, string> = { mon: "M", tue: "T", wed: "W", thu: "T", fri: "F", sat: "S", sun: "S" };
export const DAY_LONG: Record<Weekday, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
export const PART_LABEL: Record<Part, string> = { morning: "Morning", afternoon: "Afternoon", evening: "Evening", night: "Night", any: "Any time" };
export const PARTS: Part[] = ["morning", "afternoon", "evening", "night"];
export const PRIORITY_LABEL: Record<Priority, string> = { must: "Must", should: "Should", nice: "Nice to have" };

export interface Routine {
  id: string; title: string; kind: "routine" | "block"; pillar: RPillar | null; part: Part; at: string | null; time: string;
  days: Weekday[]; minutes: number; priority: Priority; remind: boolean; link: "journal" | "work" | null;
  goal_id: string | null; item_id: string | null; needs_when: boolean; status: "active" | "stopped";
}
export interface RoutineView extends Routine { doneToday: "done" | "skipped" | null; strip: DayState[]; planned: number; done: number; /** Waiting for a mode (vacation, sick) to end. */ paused?: boolean }
export interface DayLoad { day: Weekday; level: Level; awake: number; blocks: number; routines: number; left: number }
export interface Suggestion { id: string; title: string; why: string; patches: { id: string }[] }
export interface Rhythm {
  day: { wake: string; shutdown: string; workStart: string; workEnd: string };
  assumedWork: { time: string; end: string; days: Weekday[]; minutes: number } | null;
  routines: RoutineView[];
  check: { days: DayLoad[]; level: Level; headline: string; line: string; suggestions: Suggestion[] };
}
export interface TodayRhythm {
  level: Level; left: number; line: string;
  slip: { kind: "routine" | "item"; id: string; title: string; minutes: number }[];
  blocks: { id: string; title: string; time: string; end: string; assumed: boolean }[];
  routines: { id: string; itemId: string | null; title: string; time: string; minutes: number; state: "done" | "skipped" | null }[];
}

export const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
export const toTime = (m: number) => { const x = Math.max(0, Math.min(1439, m)); return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
/** "45 min", "2h", "1h 30m". */
export const span = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);
export const weekdayOf = (d: Date): Weekday => (["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const)[d.getDay()]!;

export function describeDays(days: Weekday[]): string {
  const d = WEEK.filter((x) => days.includes(x));
  if (d.length === 7) return "Every day";
  if (d.join() === WORKDAYS.join()) return "Weekdays";
  if (d.join() === "sat,sun") return "Weekends";
  return d.map((x) => DAY_LONG[x].slice(0, 3)).join(", ");
}
export const describe = (r: Pick<Routine, "days" | "time" | "minutes" | "kind">) =>
  `${describeDays(r.days)}, ${r.time}${r.kind === "block" ? ` to ${toTime(toMin(r.time) + r.minutes)}` : ""} · ${span(r.minutes)}`;

/** Turn a day on or off; the last one stays. */
export function toggleDay(days: Weekday[], d: Weekday): Weekday[] {
  if (!days.includes(d)) return WEEK.filter((x) => x === d || days.includes(x));
  return days.length > 1 ? days.filter((x) => x !== d) : days;
}

export type Slot =
  | { kind: "edge"; time: string; title: string }
  | { kind: "thing"; time: string; end: string; routine: RoutineView | null; title: string; clash: boolean }
  | { kind: "free"; time: string; minutes: number };

/** Free stretches shorter than this aren't worth a line. */
const FREE_MIN = 30;

/** One normal weekday from waking up to the end: what's on it, what overlaps, and the gaps between. */
export function typicalDay(r: Rhythm, d: Weekday): Slot[] {
  const things = [
    ...r.routines.filter((x) => x.days.includes(d)).map((x) => ({ from: toMin(x.time), to: toMin(x.time) + x.minutes, routine: x as RoutineView | null, title: x.title, block: x.kind === "block" })),
    ...(r.assumedWork?.days.includes(d) ? [{ from: toMin(r.assumedWork.time), to: toMin(r.assumedWork.end), routine: null, title: "Work", block: true }] : []),
  ].sort((a, b) => a.from - b.from || b.to - a.to);
  const start = toMin(r.day.wake);
  const end = toMin(r.day.shutdown) > start ? toMin(r.day.shutdown) : 1439;
  const out: Slot[] = [{ kind: "edge", time: r.day.wake, title: "Wake up" }];
  let at = start;
  for (const x of things) {
    if (x.from - at >= FREE_MIN && at < end) out.push({ kind: "free", time: toTime(at), minutes: Math.min(x.from, end) - at });
    const clash = things.some((o) => o !== x && !(o.block && x.block) && o.from < x.to && x.from < o.to);
    out.push({ kind: "thing", time: toTime(x.from), end: toTime(x.to), routine: x.routine, title: x.title, clash });
    at = Math.max(at, x.to);
  }
  if (end - at >= FREE_MIN) out.push({ kind: "free", time: toTime(at), minutes: end - at });
  out.push({ kind: "edge", time: r.day.shutdown, title: "Day ends" });
  return out;
}

/** What the form holds. `at` null: the server finds a free time in that part of the day. */
export interface Draft {
  id: string | null; title: string; kind: "routine" | "block"; pillar: RPillar | null; part: Part; at: string | null;
  days: Weekday[]; timesPerWeek: number | null; minutes: number; priority: Priority; remind: boolean;
}
export const blankDraft = (x: Partial<Draft> = {}): Draft => ({
  id: null, title: "", kind: "routine", pillar: null, part: "morning", at: null, days: [...WEEK], timesPerWeek: null, minutes: 30, priority: "should", remind: true, ...x,
});
export const draftOf = (r: Routine): Draft => ({
  id: r.id, title: r.title, kind: r.kind, pillar: r.pillar, part: r.part, at: r.at, days: r.days, timesPerWeek: null, minutes: r.minutes, priority: r.priority, remind: r.remind,
});

/** The usual ones, one tap to start from. */
export const STARTERS: { label: string; icon: "barbell" | "books" | "notebook" | "paint-brush" | "briefcase" | "plant" | "person-simple-walk" | "phone"; draft: Draft }[] = [
  { label: "Gym", icon: "barbell", draft: blankDraft({ title: "Gym", pillar: "health", part: "morning", minutes: 60, timesPerWeek: 3 }) },
  { label: "Read", icon: "books", draft: blankDraft({ title: "Read", pillar: "wisdom", part: "evening", minutes: 30 }) },
  { label: "Journal", icon: "notebook", draft: blankDraft({ title: "Journal", pillar: "wisdom", part: "evening", minutes: 10 }) },
  { label: "Creative work", icon: "paint-brush", draft: blankDraft({ title: "Creative work", pillar: "joy", part: "morning", minutes: 60, days: [...WORKDAYS] }) },
  { label: "Work", icon: "briefcase", draft: blankDraft({ title: "Work", kind: "block", pillar: "wealth", part: "afternoon", at: "13:00", minutes: 480, days: [...WORKDAYS], priority: "must", remind: false }) },
  { label: "Meditate", icon: "plant", draft: blankDraft({ title: "Meditate", pillar: "health", part: "morning", minutes: 10 }) },
  { label: "Walk", icon: "person-simple-walk", draft: blankDraft({ title: "Walk", pillar: "health", part: "evening", minutes: 30 }) },
  { label: "Call home", icon: "phone", draft: blankDraft({ title: "Call home", pillar: "joy", part: "evening", minutes: 20, days: ["sun"] }) },
];

/** What to send when saving. An edit sends only what changed, so a rename doesn't move the time. */
export function draftBody(d: Draft, was: Routine | null): Record<string, unknown> {
  const all: Record<string, unknown> = {
    title: d.title.trim(), kind: d.kind, pillar: d.pillar, minutes: d.minutes, priority: d.priority, remind: d.remind,
    ...(d.timesPerWeek ? { timesPerWeek: d.timesPerWeek } : { days: d.days }),
  };
  const when: Record<string, unknown> = d.at ? { at: d.at } : { part: d.part };
  if (!was) return { ...all, ...when };
  const old: Record<string, unknown> = { title: was.title, kind: was.kind, pillar: was.pillar, minutes: was.minutes, priority: was.priority, remind: was.remind, days: was.days };
  const out = Object.fromEntries(Object.entries(all).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(old[k])));
  if (d.at !== was.at || (!d.at && d.part !== was.part) || was.needs_when) Object.assign(out, when);
  return out;
}
