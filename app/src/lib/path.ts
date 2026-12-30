import { describeDays, span, WEEK, type DayLoad, type Part, type RPillar, type Weekday } from "./rhythm.ts";

/**
 * A goal's path, as the app words and edits it: milestones, small steps to the one you're on, and what you
 * locked in. The server does the counting (server/src/domain/pathPlan.ts). No app imports, so this tests in
 * plain Node.
 */
export interface PStep { id: string; title: string; minutes: number; times: number; done?: number }
export interface PMilestone { id: string; title: string; proof: string | null; due: string; sessions: number; steps: PStep[]; reached_on: string | null; left?: number; total?: number;
  measure?: { track: string; at: number } | null; side?: boolean; auto?: boolean; met?: boolean; /** "1 of 3 poems" */ line?: string | null }
export type TrackKind = "count" | "best" | "total" | "latest";
export interface PTrack { id: string; kind: TrackKind; label: string; unit: string; list: string | null; from: number | null; health: "weight" | null; value?: number | null; target?: number | null }
export interface GoalLog { id: string; kind: "log" | "finish"; track_id: string | null; day: string; amount: number | null; note: string | null; item_id: string | null; item_title?: string | null; source: "you" | "chat" | "journal" | "health" }
export interface GoalItem { id: string; track: string; title: string; notes: string | null; status: string; progress: { current?: number; total?: number; unit?: string } | null; on: string | null }
export interface HistoryDay { day: string; state: StripDay; did: string[]; logs: GoalLog[]; finished: { id: string; title: string }[] }
export interface FailSafe { if: string; then: string }
export type StripDay = "step" | "small" | "missed" | "off" | "ahead";
export type ChangeKind = "later" | "fewer_days" | "more_days" | "smaller";
export interface PathOption { kind: ChangeKind; title: string; line: string }
export interface PathView {
  goal: { id: string; title: string; pillar: RPillar; why: string | null; measure: string | null; due_date: string | null; status: string };
  status: "locked" | "done" | "stopped"; state: "step" | "check" | "plan" | "finished";
  days: Weekday[]; time: string | null; minutes: number | null; small: string | null; obstacle: FailSafe | null; witness: string | null;
  lockedOn: string; finishedOn: string | null; reminder: boolean; itemId: string | null;
  milestones: PMilestone[]; currentId: string | null;
  step: { id: string; title: string; minutes: number; go: number; times: number; nth: number; of: number } | null;
  today: { isGoalDay: boolean; paused: boolean; nextDay: string | null; did: { title: string; kind: "step" | "small" }[]; leadSmall: boolean; missed: number };
  spare: number; lands: string | null; ask: "missed" | "late" | null; options: PathOption[];
  strip: StripDay[]; changes: { on: string; kind: ChangeKind; reason: string | null; line: string }[];
  totals: { steps: number; small: number; days: number };
  /** Missing on a copy kept from before the update. */
  canLog?: boolean; byWorkout?: boolean; tracks?: PTrack[]; results?: GoalItem[]; working?: GoalItem[]; waiting?: { id: string; title: string; track: string }[]; history?: HistoryDay[];
}
/** A focus goal with no path yet, with the days it already keeps. */
export interface ToSetUp { goal: { id: string; title: string; pillar: RPillar; why: string | null; measure: string | null; due_date: string | null }; action: string | null; days: Weekday[]; time: string | null; minutes: number }
export interface Fit { lands: string; fits: boolean; available: number; needed: number; needDays: number | null }
export interface WeekTry { time: string; days: Pick<DayLoad, "day" | "left" | "level">[] }
export interface Question { q: string; options: string[] }

// ---------------------------------------------------------------- the journey's draft

export const STAGES = ["goal", "now", "week", "way", "steps", "hard", "lock"] as const;
export type Stage = (typeof STAGES)[number];

export interface PathDraft {
  lockKey: string; stage: Stage; goalId: string | null; pillar: RPillar | null; title: string; why: string; measure: string; due: string | null;
  questions: Question[] | null; answers: Record<string, string>;
  days: Weekday[]; minutes: number; part: Part;
  milestones: PMilestone[]; fit: Fit | null; week: WeekTry | null; by: "magnus" | "built_in" | null;
  /** What the plan was made from. When it no longer matches, the plan is made again. */
  madeFrom: string | null;
  small: string; obstacles: FailSafe[]; obstacle: FailSafe; witness: string;
  tracks?: PTrack[]; byWorkout?: boolean;
}

export const blankDraft = (lockKey: string): PathDraft => ({
  lockKey, stage: "goal", goalId: null, pillar: null, title: "", why: "", measure: "", due: null, questions: null, answers: {},
  days: [], minutes: 25, part: "any", milestones: [], fit: null, week: null, by: null, madeFrom: null, small: "", obstacles: [], obstacle: { if: "", then: "" }, witness: "",
});

/** The questions depend on the goal; the plan on the goal, the answers and the week. */
export const goalWords = (d: PathDraft) => [d.pillar, d.title.trim(), d.why.trim(), d.measure.trim()].join("|");
export const planWords = (d: PathDraft) => [goalWords(d), d.due, d.days.join(), d.minutes, JSON.stringify(d.answers)].join("|");

export function ready(d: PathDraft, stage: Stage): boolean {
  switch (stage) {
    case "goal": return !!d.pillar && d.title.trim().length > 2 && !!d.due;
    case "week": return d.days.length > 0;
    case "way": return d.milestones.some((m) => m.title.trim());
    case "steps": return !!d.milestones[0]?.steps.some((s) => s.title.trim());
    default: return true;
  }
}

/** The days with the most room, spread out: three to begin with, because a plan with days off survives. */
export function pickDays(loads: Pick<DayLoad, "day" | "left">[], n = 4): Weekday[] {
  const out: Weekday[] = [];
  const pool = [...loads];
  while (out.length < n && pool.length) {
    const near = (d: Weekday) => out.some((x) => { const g = Math.abs(WEEK.indexOf(x) - WEEK.indexOf(d)); return Math.min(g, 7 - g) === 1; });
    pool.sort((a, b) => Number(near(a.day)) - Number(near(b.day)) || b.left - a.left || WEEK.indexOf(a.day) - WEEK.indexOf(b.day));
    out.push(pool.shift()!.day);
  }
  return WEEK.filter((d) => out.includes(d));
}

export function lockBody(d: PathDraft) {
  return {
    lockKey: d.lockKey, goal: goalBody(d), days: d.days, minutes: d.minutes, part: d.part === "any" ? null : d.part,
    /** The time they were shown is the time they get. */
    at: d.week?.time ?? null,
    milestones: d.milestones.filter((m) => m.title.trim()).map(milestoneBody),
    small: d.small.trim() || null, obstacle: d.obstacle.if.trim() && d.obstacle.then.trim() ? d.obstacle : null, witness: d.witness.trim() || null,
    tracks: (d.tracks ?? []).map(trackBody), byWorkout: !!d.byWorkout,
  };
}
export const goalBody = (d: PathDraft) => ({ id: d.goalId, pillar: d.pillar, title: d.title.trim(), why: d.why.trim() || null, measure: d.measure.trim() || null, due: d.due });
export const stepBody = (s: PStep) => ({ id: s.id, title: s.title.trim(), minutes: s.minutes, times: s.times });
export const milestoneBody = (m: PMilestone) => ({ id: m.id, title: m.title.trim(), proof: m.proof?.trim() || null, sessions: m.sessions, steps: m.steps.filter((s) => s.title.trim()).map(stepBody), measure: m.measure ?? null, side: !!m.side });
export const trackBody = ({ id, kind, label, unit, list, from, health }: PTrack) => ({ id, kind, label, unit, list, from, health });

// ---------------------------------------------------------------- dates

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number) => { const d = utc(day); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const daysTo = (from: string, to: string) => Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);
/** "14 Feb", with the year when it isn't this one. */
export const niceDay = (day: string, today: string) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}${day.slice(0, 4) === today.slice(0, 4) ? "" : ` ${day.slice(0, 4)}`}`;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** "Tomorrow", "Thursday". For the next week only. */
export const nextName = (day: string, today: string) => (daysTo(today, day) === 1 ? "Tomorrow" : DAY_NAMES[utc(day).getUTCDay()]!);

export function dueChoices(today: string): { label: string; due: string }[] {
  const y = Number(today.slice(0, 4));
  const end = `${y}-12-31`;
  const yearEnd = daysTo(today, end) >= 100 ? { label: `End of ${y}`, due: end } : { label: `End of ${y + 1}`, due: `${y + 1}-12-31` };
  return [{ label: "A month", due: addDays(today, 30) }, { label: "3 months", due: addDays(today, 91) }, { label: "6 months", due: addDays(today, 182) }, yearEnd];
}

// ---------------------------------------------------------------- words

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export const whenLine = (p: Pick<PathView, "days" | "time" | "minutes">) => [describeDays(p.days), p.time].filter(Boolean).join(", ") + (p.minutes ? ` · ${span(p.minutes)}` : "");

/** "Go 2 of 5" for a step that takes several. */
export const goLine = (s: { go: number; times: number }) => (s.times > 1 ? `go ${Math.min(s.go, s.times)} of ${s.times}` : null);

/** How it's going, in the one number that matters. */
export function spareLine(p: Pick<PathView, "spare" | "milestones" | "currentId" | "lands">, today: string): string {
  const m = p.milestones.find((x) => x.id === p.currentId);
  if (!m) return "";
  const by = niceDay(m.due, today);
  if (p.spare < 0) return `${many(-p.spare, "day")} short for ${by}${p.lands ? `. At this pace, ${niceDay(p.lands, today)}` : ""}`;
  if (p.spare === 0) return `No days to spare before ${by}`;
  return `${many(p.spare, "day")} to spare before ${by}`;
}

/** Whether the plan fits the date, and what would make it. */
export function fitLine(f: Fit, due: string, today: string): string {
  if (f.fits) {
    const early = daysTo(f.lands, due);
    return `${many(f.needed, "sitting")}, done around ${niceDay(f.lands, today)}${early > 6 ? `. That's ${early > 20 ? many(Math.round(early / 7), "week") : many(early, "day")} before your date` : ""}.`;
  }
  return `This takes ${many(f.needed, "sitting")} and there are ${f.available} before ${niceDay(due, today)}. It would land on ${niceDay(f.lands, today)}.`;
}

export const askTitle = (p: Pick<PathView, "ask" | "today">) => (p.ask === "missed" ? "Is the plan too heavy?" : "This date won't hold at this pace");

/** Everything on the contract in one message, for the person they want to tell. */
export function tellText(p: Pick<PathView, "goal" | "days" | "milestones">, today: string): string {
  const first = p.milestones.find((m) => !m.reached_on);
  return `I've locked in a goal: ${p.goal.title}${p.goal.due_date ? `, by ${niceDay(p.goal.due_date, today)}` : ""}. I'm on it ${describeDays(p.days).toLowerCase() === "every day" ? "every day" : `on ${describeDays(p.days)}`}.${first ? ` First stop: ${first.title}, by ${niceDay(first.due, today)}. Ask me about it then.` : ""}`;
}

/** What the screen shows until the server has answered. */
export function ticked(p: PathView, kind: "step" | "small" | null): PathView {
  const did = kind === null ? p.today.did.slice(0, -1) : [...p.today.did, { kind, title: kind === "small" ? p.small ?? "" : p.step?.title ?? "" }];
  return { ...p, ask: null, today: { ...p.today, did } };
}

/** Done, current and ahead, as a share of the way: reached milestones count whole, the current one by its steps. */
export function along(p: Pick<PathView, "milestones">): number {
  const all = p.milestones.reduce((s, m) => s + (m.total ?? m.sessions), 0);
  const done = p.milestones.reduce((s, m) => s + (m.reached_on ? m.total ?? m.sessions : (m.total ?? m.sessions) - (m.left ?? m.sessions)), 0);
  return all ? done / all : 0;
}

export const move = <T,>(xs: T[], from: number, by: number): T[] => {
  const to = from + by;
  if (to < 0 || to >= xs.length) return xs;
  const out = [...xs];
  [out[from], out[to]] = [out[to]!, out[from]!];
  return out;
};

// ---------------------------------------------------------------- what they did

/** Lists of things they write: what's logged is a line of the piece. */
export const WRITES = new Set(["poetry", "stories"]);
/** What a log for this goal is about: a line they write, pages of a book, a number, or just words. */
export function logShape(p: Pick<PathView, "tracks">): { kind: "write" | "pick" | "number" | "words"; list: PTrack | null; numbers: PTrack[] } {
  const tracks = p.tracks ?? [];
  const list = tracks.find((x) => x.kind === "count") ?? null;
  const numbers = tracks.filter((x) => x.kind !== "count");
  return { list, numbers, kind: list ? (WRITES.has(list.list ?? "") ? "write" : "pick") : numbers.length ? "number" : "words" };
}
/** The button that opens it. */
export const logVerb = (p: Pick<PathView, "tracks">, again = false) => ({ write: again ? "Write another line" : "Write today's line", pick: "Log what you did", number: "Log how it went", words: "Note what you did" })[logShape(p).kind];

/** "poems" to "poem": what one of them is called. */
export const oneOf = (unit: string) => (/[^aeiou\s]ies$/i.test(unit) && !/movies$/i.test(unit) ? unit.replace(/ies$/i, "y") : unit.replace(/s$/i, ""));

export const num = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });
/** "20 pages", but "₹1,50,000". */
export const withUnit = (n: number, unit?: string | null) => (!unit ? num(n) : /^[₹$€£¥]$/.test(unit.trim()) ? `${unit.trim()}${num(n)}` : `${num(n)} ${unit}`);
/** "2,500.5" or "2.5" as typed. Null when it isn't a number yet. */
export function readNumber(s: string): number | null {
  const n = Number(s.replace(/,/g, "").trim());
  return s.trim() && Number.isFinite(n) && n >= 0 ? n : null;
}

/** "4 of 12", "best 2.5, going for 5", for a tile on the goal's page. */
export function trackLine(x: PTrack): { big: string; small: string } {
  if (x.kind === "best" || x.kind === "latest") {
    if (x.value == null) return x.target != null ? { big: withUnit(x.target, x.unit), small: "to reach" } : { big: "–", small: "nothing logged yet" };
    return { big: withUnit(x.value, x.unit), small: [x.kind === "best" ? "best so far" : "now", x.target != null ? `${withUnit(x.target, x.unit)} to reach` : null].filter(Boolean).join(", ") };
  }
  const going = x.target != null ? `of ${withUnit(x.target, x.unit)}` : x.unit;
  return { big: x.value == null ? "0" : num(x.value), small: going };
}
export const logAmount = (l: Pick<GoalLog, "amount" | "track_id">, tracks: PTrack[] = [], pages = "pages") => {
  if (l.amount == null) return null;
  const unit = l.track_id ? tracks.find((x) => x.id === l.track_id)?.unit ?? "" : pages;
  return withUnit(l.amount, unit);
};

/** Milestones reached by what was just logged. */
export const justReached = (before: Pick<PathView, "milestones">, after: Pick<PathView, "milestones">) =>
  after.milestones.filter((m) => m.reached_on && !before.milestones.find((b) => b.id === m.id)?.reached_on);

const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const dayName = (day: string, today: string) => (day === today ? "Today" : day === addDays(today, -1) ? "Yesterday" : `${SHORT[utc(day).getUTCDay()]} ${niceDay(day, today)}`);
/** Late is fine for a week. */
export const canCatchUp = (h: Pick<HistoryDay, "day" | "state">, today: string) => h.state === "missed" && daysTo(h.day, today) <= 7;

/** How a milestone is known: by a number, or by their own word. */
export function measureText(m: Pick<PMilestone, "measure" | "line">, tracks: PTrack[] = []): string | null {
  if (m.line) return m.line;
  const x = m.measure && tracks.find((y) => y.id === m.measure!.track);
  return x ? ((n) => (x.kind === "best" ? `When you do ${n} in one go` : x.kind === "latest" ? `When it's ${n}` : `When you have ${n}`))(withUnit(m.measure!.at, x.unit)) : null;
}

/** New milestones go before the last one: the last is the goal itself. */
export const addMilestone = (ms: PMilestone[], m: PMilestone) => (ms.length < 2 ? [m, ...ms].sort((a, b) => b.steps.length - a.steps.length) : [...ms.slice(0, -1), m, ms[ms.length - 1]!]);

/** Drafting an old goal: what it already has, so nothing is asked again. */
export function draftFrom(g: ToSetUp, lockKey: string, today: string): PathDraft {
  const year = today.slice(5) > "12-14" ? Number(today.slice(0, 4)) + 1 : Number(today.slice(0, 4));
  return {
    ...blankDraft(lockKey), stage: "way", goalId: g.goal.id, pillar: g.goal.pillar, title: g.goal.title, why: g.goal.why ?? "", measure: g.goal.measure ?? "",
    due: g.goal.due_date && g.goal.due_date > today ? g.goal.due_date : `${year}-12-31`, questions: [], days: g.days, minutes: g.minutes,
  };
}
