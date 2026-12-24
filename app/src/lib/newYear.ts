/**
 * The New Year journey's small rules: the window it's offered in, the built-in breakdown Magnus falls
 * back to, tap options, and how the draft becomes what's saved. No app imports, so they test in plain Node.
 */

export type YPillar = "health" | "wealth" | "wisdom" | "joy";
export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export const WEEK: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const DAY_SHORT: Record<Weekday, string> = { mon: "M", tue: "T", wed: "W", thu: "T", fri: "F", sat: "S", sun: "S" };
const DAY_NAME: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

export type HabitPart = "morning" | "afternoon" | "evening" | "night";
export interface Habit { action: string; every: "day" | "weekday" | "week"; on: Weekday[] | null; time?: string | null; part?: HabitPart | null }
export interface FailSafe { if: string; then: string }
export interface Breakdown { measure: string; milestones: string[]; habit: Habit; minimum: string; failSafe: FailSafe; pictureQueries?: string[]; lastTime?: LastTime }
/** For a goal carried on: what worked and what didn't last time, from what actually happened. */
export interface LastTime { worked: string[]; didnt: string[] }

/** What they decided about a goal that was open when the year ended. */
export type GoalChoice = "keep" | "level_up" | "done" | "let_go";

export interface PlanGoal {
  key: string;
  pillar: YPillar;
  title: string;
  why: string;
  /** Carried on from an open goal (keep) or grown out of one (level up). */
  fromId: string | null;
  fromChoice: "keep" | "level_up" | null;
  measure: string;
  milestones: string[];
  habit: Habit;
  minimum: string;
  failSafe: FailSafe;
  picture: string | null;
  /** Who took a stock picture they picked, and its licence: "Ana · CC BY 4.0". */
  pictureCredit?: string | null;
  /** The breakdown has been filled in (by Magnus or the built-in one), so don't overwrite their edits. */
  planned: boolean;
  /** Plan fields they typed themselves. Everything else was filled in and follows the goal when it's rewritten. */
  edited?: PlanField[];
  /** The goal, why and pillar the plan was made for, and whether Magnus (not the built-in) made it. */
  plannedFor?: string;
  byMagnus?: boolean;
  lastTime?: LastTime | null;
}

export type PlanField = "measure" | "m0" | "m1" | "m2" | "m3" | "habit" | "minimum" | "failSafe";

export interface Draft {
  year: number;
  step: string;
  rating: number | null;
  wins: string[];
  lessons: string[];
  leave: string[];
  choices: Record<string, { choice: GoalChoice; newTitle?: string }>;
  word: string;
  northStar: string;
  goals: PlanGoal[];
  letter: string;
  finishKey: string;
}

/** Offered from 15 Dec to 31 Jan. Returns the year being planned, or null outside the window. */
export function journeyYear(today: string): number | null {
  const y = Number(today.slice(0, 4));
  const md = today.slice(5);
  if (md >= "12-15") return y + 1;
  if (md <= "01-31") return y;
  return null;
}

export const WORDS = ["Build", "Focus", "Strong", "Calm", "Brave", "Ship", "Grow", "Simple", "Present", "Momentum", "Deep", "Free", "Steady", "Bold", "Light", "Together"];
export const LESSON_CHIPS = ["Fewer goals, done better", "Consistency beats intensity", "Rest is part of the plan", "Say no more often", "Start before I'm ready", "Ask for help sooner"];
export const LEAVE_CHIPS = ["Doomscrolling", "Overcommitting", "Late nights", "Waiting to feel ready", "Comparing myself", "Perfectionism", "Saying yes to everything"];
export const MAX_GOALS = 4;

/** Words to cheer the year's numbers with, from how many days they showed up. */
export function yearHeadline(s: { daysCaptured: number; itemsDone: number; captures: number } | null): string {
  if (!s || (s.captures === 0 && s.itemsDone === 0)) return "A fresh start. That counts too.";
  if (s.daysCaptured >= 100) return "You kept showing up. Look at this.";
  if (s.daysCaptured >= 30) return "Real momentum. Let's build on it.";
  return "You started. Next year, you keep going.";
}

const has = (t: string, ...words: string[]) => words.some((w) => t.includes(w));

/**
 * The breakdown shown at once, before (or instead of) Magnus's: a steady action, a minimum and an
 * if-then that fit most goals in the pillar, with a few common goal shapes spotted from the words.
 */
export function builtInBreakdown(pillar: YPillar, title: string, measure = ""): Breakdown {
  const t = title.toLowerCase();
  const done = measure.trim() || title.trim();
  const milestones = ["Started, and steady for 8 weeks", "A quarter of the way, on rhythm", "Halfway, past the slump", `Done: ${done}`];
  if (pillar === "health" || has(t, "run", "gym", "weight", "kg", "fit", "yoga", "walk", "marathon", "10k", "5k", "sleep")) {
    if (has(t, "sleep")) return { measure: measure || "In bed by 11 on 5 nights a week", milestones, habit: { action: "Phone away at 10:30 pm", every: "day", on: null }, minimum: "Lights off by midnight", failSafe: { if: "a late night happens", then: "skip caffeine and sleep early the next day" } };
    return {
      measure: measure || title, milestones,
      habit: { action: has(t, "run", "marathon", "10k", "5k") ? "Run 30 min" : "Move for 30 min", every: "week", on: ["mon", "wed", "fri"] },
      minimum: "Shoes on, move for 5 min",
      failSafe: { if: "I miss two days in a row", then: "do the minimum first thing next morning" },
    };
  }
  if (pillar === "wisdom" || has(t, "read", "book", "learn", "course", "write")) {
    if (has(t, "write")) return { measure: measure || title, milestones, habit: { action: "Write 300 words", every: "weekday", on: null }, minimum: "Write one sentence", failSafe: { if: "I skip three days", then: "write 10 min before opening my phone" } };
    return {
      measure: measure || title, milestones,
      habit: { action: has(t, "read", "book") ? "Read 20 pages" : "Learn for 30 min", every: "day", on: null },
      minimum: has(t, "read", "book") ? "Read one page" : "Do one 5-min lesson",
      failSafe: { if: "I skip a few days", then: "do the minimum in bed tonight" },
    };
  }
  if (pillar === "wealth" || has(t, "save", "invest", "ship", "launch", "business", "job", "salary", "lakh", "crore")) {
    if (has(t, "save", "invest", "lakh", "crore")) return { measure: measure || title, milestones, habit: { action: "Move savings on payday", every: "week", on: ["mon"] }, minimum: "Check balance and log one spend", failSafe: { if: "a big expense comes up", then: "save a smaller amount, never zero" } };
    return {
      measure: measure || title, milestones,
      habit: { action: "Deep work on it for 1 hour", every: "weekday", on: null },
      minimum: "Open it and do 2 min",
      failSafe: { if: "work runs late", then: "do 15 min before breakfast" },
    };
  }
  return {
    measure: measure || title, milestones,
    habit: { action: "Plan or do one step", every: "week", on: ["sat"] },
    minimum: "Write down the next step",
    failSafe: { if: "weekends fill up", then: "block a date in the calendar right away" },
  };
}

/** "Every Mon, Wed, Fri", "Every weekday", "Every day". */
export function habitWhen(h: Pick<Habit, "every" | "on">): string {
  if (h.every === "day") return "Every day";
  if (h.every === "weekday") return "Every weekday";
  const on = WEEK.filter((d) => (h.on ?? []).includes(d));
  return on.length ? `Every ${on.map((d) => DAY_NAME[d]).join(", ")}` : "Every week";
}

/** The part of the day it goes in: what they picked, or the usual one for a thing like this. Shown picked, so it's never a silent guess. */
export function habitPart(h: Pick<Habit, "action" | "part">): HabitPart {
  if (h.part) return h.part;
  const a = h.action.toLowerCase();
  if (/\b(read|book|journal|diary|stretch|family|phone away|dinner)\b/.test(a)) return "evening";
  if (/\b(call|savings|email|admin)\b/.test(a)) return "afternoon";
  return "morning";
}

/** Toggle a day for a "Pick days" habit; the last day can't be taken off. */
export function toggleDay(on: Weekday[] | null, d: Weekday): Weekday[] {
  const cur = on ?? [];
  if (cur.includes(d)) return cur.length > 1 ? cur.filter((x) => x !== d) : cur;
  return WEEK.filter((x) => x === d || cur.includes(x));
}

/** Goals open at year end become the starting slots of next year: kept as they are, or levelled up to the new title. */
export function seedGoals(
  open: { id: string; pillar: YPillar; title: string; why: string | null; measure: string | null; status: string }[],
  choices: Draft["choices"], existing: PlanGoal[], newKey: () => string,
): PlanGoal[] {
  const out = existing.filter((g) => !g.fromId || choices[g.fromId]?.choice === g.fromChoice);
  // Focus goals first, so the one that led last season leads its pillar again.
  const sorted = [...open].sort((a, b) => (a.status === "focus" ? 0 : 1) - (b.status === "focus" ? 0 : 1));
  for (const g of sorted) {
    const c = choices[g.id];
    if (!c || (c.choice !== "keep" && c.choice !== "level_up")) continue;
    if (out.some((x) => x.fromId === g.id)) continue;
    if (out.length >= MAX_GOALS) break;
    const title = c.choice === "level_up" ? (c.newTitle?.trim() || g.title) : g.title;
    out.push(blankGoal(newKey(), g.pillar, title, {
      why: g.why ?? "", measure: c.choice === "keep" ? g.measure ?? "" : "", fromId: g.id, fromChoice: c.choice,
    }));
  }
  return out;
}

export function blankGoal(key: string, pillar: YPillar, title = "", extra: Partial<PlanGoal> = {}): PlanGoal {
  return {
    key, pillar, title, why: "", fromId: null, fromChoice: null, measure: "", milestones: ["", "", "", ""],
    habit: { action: "", every: "day", on: null }, minimum: "", failSafe: { if: "", then: "" }, picture: null, planned: false, edited: [], ...extra,
  };
}

/** Fill a goal's plan from a breakdown. Fields they typed themselves stay; everything else takes the breakdown. */
/** What a plan was made for: a different goal, why or pillar means Magnus plans it again. */
export function planSig(g: Pick<PlanGoal, "pillar" | "title" | "why">): string {
  return `${g.pillar}|${g.title.trim()}|${g.why.trim()}`;
}

/** Every goal gets Magnus's own fresh plan for what it says now; the built-in one only holds the place. */
export function needsPlan(g: PlanGoal): boolean {
  return !g.planned || g.plannedFor !== planSig(g) || !g.byMagnus;
}

export function applyBreakdown(g: PlanGoal, b: Breakdown, byMagnus = false): PlanGoal {
  const mine = new Set(g.edited ?? []);
  const ms = [0, 1, 2, 3].map((i) => (mine.has(`m${i}` as PlanField) ? g.milestones[i] ?? "" : b.milestones[i] ?? ""));
  return {
    ...g, planned: true, plannedFor: planSig(g), byMagnus, lastTime: b.lastTime ?? (byMagnus ? null : g.lastTime ?? null),
    measure: mine.has("measure") ? g.measure : b.measure,
    milestones: ms,
    habit: mine.has("habit") ? g.habit : b.habit,
    minimum: mine.has("minimum") ? g.minimum : b.minimum,
    failSafe: mine.has("failSafe") ? g.failSafe : b.failSafe,
  };
}

/** The measure they typed themselves, for a breakdown to build on; a filled-in or carried-over one doesn't count. */
export function ownMeasure(g: PlanGoal): string {
  return (g.edited ?? []).includes("measure") ? g.measure : "";
}

/**
 * The goal was renamed, its why changed or it moved to another pillar: clear the plan fields that were filled in (by Magnus,
 * the built-in breakdown or the old goal it came from), keep the ones they typed, and plan it afresh.
 */
export function replanGoal(g: PlanGoal, patch: Partial<Pick<PlanGoal, "title" | "pillar" | "why">>): PlanGoal {
  const next = { ...g, ...patch };
  if (next.title.trim() === g.title.trim() && next.pillar === g.pillar && next.why.trim() === g.why.trim()) return next;
  const mine = new Set(g.edited ?? []);
  return {
    ...next, planned: false,
    measure: mine.has("measure") ? g.measure : "",
    milestones: [0, 1, 2, 3].map((i) => (mine.has(`m${i}` as PlanField) ? g.milestones[i] ?? "" : "")),
    habit: mine.has("habit") ? g.habit : { action: "", every: "day", on: null },
    minimum: mine.has("minimum") ? g.minimum : "",
    failSafe: mine.has("failSafe") ? g.failSafe : { if: "", then: "" },
  };
}

/** Mark plan fields as typed by them, so a breakdown or a rename never overwrites them. */
export function markEdited(g: PlanGoal, ...fields: PlanField[]): PlanField[] {
  return [...new Set([...(g.edited ?? []), ...fields])];
}

/** A goal is ready to lock in when it has a name and a steady action or a minimum. */
export function goalReady(g: PlanGoal): boolean {
  return !!g.title.trim() && (!!g.habit.action.trim() || !!g.minimum.trim());
}

/** What the server saves: closed goals, the year's goals with their plans, the look back, the word and the letter. */
export function finishBody(d: Draft, open: { id: string }[]) {
  // Kept goals that didn't become a year goal stay open as they are; level-ups are closed by the server.
  const closeGoals: { id: string; status: "done" | "dropped" }[] = [];
  for (const g of open) {
    const c = d.choices[g.id]?.choice;
    if (c === "done") closeGoals.push({ id: g.id, status: "done" });
    else if (c === "let_go") closeGoals.push({ id: g.id, status: "dropped" });
  }
  const clean = (s: string) => s.trim();
  return {
    finishKey: d.finishKey, year: d.year,
    word: clean(d.word) || null, northStar: clean(d.northStar) || null,
    lookBack: { rating: d.rating, wins: d.wins, lessons: d.lessons, leave: d.leave },
    letter: clean(d.letter) || null,
    closeGoals,
    goals: d.goals.filter((g) => g.title.trim()).map((g) => ({
      id: g.fromChoice === "keep" ? g.fromId : null,
      builtOn: g.fromChoice === "level_up" ? g.fromId : null,
      pillar: g.pillar, title: clean(g.title), why: clean(g.why) || null, measure: clean(g.measure) || null,
      milestones: g.milestones.map(clean).filter(Boolean),
      habit: g.habit.action.trim() ? { action: clean(g.habit.action), every: g.habit.every, on: g.habit.every === "week" ? g.habit.on : null, time: g.habit.time ?? null, part: habitPart(g.habit) } : null,
      minimum: clean(g.minimum) || null,
      failSafe: g.failSafe.if.trim() && g.failSafe.then.trim() ? { if: clean(g.failSafe.if), then: clean(g.failSafe.then) } : null,
    })),
  };
}
