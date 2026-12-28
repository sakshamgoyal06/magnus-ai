import type { PartOfDay } from "./joy.js";
import { daysBetween } from "./time.js";
import { describeKey, emptyTaste, sizeOf, tasteBoost, type PickFeatures, type Taste } from "./taste.js";
import type { Item, ModeKind, Pillar } from "./types.js";

/**
 * The situation right now, read from the phone and the server without asking anything.
 * Labels only: the phone turns its location into "home" / "work" / "out" before sending.
 */
export interface Situation {
  place: string | null;
  /** People they're with now (from today's plans), by name. */
  company: string[];
  moving: boolean | null;
  /** 0..1 */
  battery: number | null;
  headphones: boolean | null;
}

export const NO_SITUATION: Situation = { place: null, company: [], moving: null, battery: null, headphones: null };

export interface WhatNowContext {
  today: string;
  /** Minutes until the next calendar event, or null when the rest of the day is free. */
  minutesFree: number | null;
  pillarOrder: Pillar[];
  focusGoalIds: string[];
  /** 0 (on pace) to 1 (far behind), per goal. */
  goalGap: Record<string, number>;
  energy: "low" | "medium" | "high";
  mode: ModeKind | null;
  /** Items the person said Not now to in this sitting. */
  notNow: string[];
  // ---- learned context (optional: older callers and tests leave them out) ----
  partOfDay?: PartOfDay;
  situation?: Situation;
  taste?: Taste;
  /** Items with a recent Not now (a few hours' rest), from the pick log. */
  cooldown?: string[];
  /** Item id -> how many recent captures came back to the same words. */
  echo?: Record<string, number>;
  /** 0..1, random per request. Under EXPLORE_RATE the runner-up is offered when it's close. */
  explore?: number;
}

export interface Pick {
  item: Item;
  minutes: number;
  score: number;
  why: string;
  kind: "task" | "joy";
  lighter: boolean;
  /** Every reason the code found, best first (the why uses the first two). */
  reasons: string[];
  /** For a vague item: the small first action to do instead of "the whole thing". */
  firstStep: string | null;
  features: PickFeatures;
  explore: boolean;
}

const TASK_TYPES = new Set(["todo", "follow_up", "waiting_on", "idea"]);
const DEFAULT_MINUTES = 25;
const FIRST_STEP_MINUTES = 10;
export const EXPLORE_RATE = 0.1;

export function estimateMinutes(item: Item): number {
  if (item.fit?.vague && item.fit.first_step) return FIRST_STEP_MINUTES;
  return item.fit?.minutes ?? (item.type === "follow_up" || item.type === "waiting_on" ? 10 : DEFAULT_MINUTES);
}

function guessEffort(item: Item, minutes: number): "low" | "medium" | "high" {
  return item.fit?.energy ?? (minutes <= 15 ? "low" : minutes >= 60 ? "high" : "medium");
}

const cap = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;

function scoreTask(item: Item, ctx: WhatNowContext): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
  const sit = ctx.situation ?? NO_SITUATION;
  if (item.due_date) {
    const days = daysBetween(ctx.today, item.due_date);
    if (days <= 0) { score += 40; reasons.push(days < 0 ? "past its date" : "due today"); }
    else if (days <= 2) { score += 25; reasons.push(days === 1 ? "due tomorrow" : "due in 2 days"); }
    else if (days <= 7) { score += 10; reasons.push(`due in ${days} days`); }
  }
  if (item.goal_id && ctx.focusGoalIds.includes(item.goal_id)) { score += 25; reasons.push("moves your focus goal"); }
  if (item.goal_id && ctx.goalGap[item.goal_id]) score += Math.round(15 * ctx.goalGap[item.goal_id]);
  if (item.pillar) {
    const rank = ctx.pillarOrder.indexOf(item.pillar);
    if (rank >= 0) {
      score += (4 - rank) * 5;
      if (rank === 0) reasons.push(`${cap(item.pillar)} is rank 1`);
    }
  }
  if (item.status === "doing") { score += 10; reasons.push("already started"); }
  const minutes = estimateMinutes(item);
  if (ctx.minutesFree != null && minutes > ctx.minutesFree) score -= 30;
  else if (ctx.minutesFree != null) reasons.push(`fits the ${ctx.minutesFree} min before your next event`);
  const energy = item.fit?.energy;
  if (ctx.energy === "low" && energy === "high") score -= 20;
  if (ctx.energy === "high" && energy === "high") score += 5;

  // Where they are and what it needs.
  const needs = item.fit?.needs ?? [];
  if (needs.includes("out")) {
    if (sit.place === "out") { score += 10; reasons.push("you're already out"); }
    else if (sit.place === "home" || sit.place === "work") score -= 15;
  }
  if ((needs.includes("laptop") || needs.includes("quiet")) && (sit.moving || sit.place === "out")) score -= 25;
  if (needs.includes("person")) {
    const who = item.person?.toLowerCase();
    if (who && sit.company.some((c) => c.toLowerCase() === who)) { score += 12; reasons.push(`you're with ${item.person}`); }
    else score -= 3;
  }
  if (sit.battery != null && sit.battery < 0.15 && needs.includes("phone") && minutes > 15) score -= 10;

  // Things that pull at them: just added, or something they keep coming back to.
  const echo = ctx.echo?.[item.id] ?? 0;
  if (echo >= 2) { score += 8; reasons.push("you keep coming back to it"); }
  const age = daysBetween(item.created_at.slice(0, 10), ctx.today);
  if (age <= 7 && !item.due_date) { score += 4; reasons.push("added this week"); }

  // What they tend to take at this time.
  if (ctx.taste && ctx.partOfDay) {
    const t = tasteBoost(ctx.taste, featuresOf(item, "task", ctx));
    score += t.points;
    if (t.liked) reasons.push(`you usually take ${describeKey(t.liked)}`);
  }
  return { score, reasons };
}

function isLight(item: Item): boolean {
  return estimateMinutes(item) <= 15 || item.fit?.energy === "low";
}

export function featuresOf(item: Item, kind: "task" | "joy", ctx: Pick_<WhatNowContext, "partOfDay" | "situation">): PickFeatures {
  const minutes = kind === "joy" ? item.fit?.minutes ?? 30 : estimateMinutes(item);
  return {
    kind, itemType: item.type, list: item.list, pillar: item.pillar, size: sizeOf(minutes), effort: guessEffort(item, minutes),
    partOfDay: ctx.partOfDay ?? "afternoon", withSomeone: !!ctx.situation?.company.length,
  };
}
type Pick_<T, K extends keyof T> = { [P in K]?: T[P] };

/**
 * Exactly one thing to do now. Paused, someday and done items are never picked.
 * After two Not nows, or on a minimum viable / low mood / sick day, only light picks are offered.
 * When no task is left, a Joy list item that fits the free time is offered instead.
 */
export function whatNow(items: Item[], ctx: WhatNowContext): Pick | null {
  const lighter = ctx.notNow.length >= 2 || ctx.mode === "mvd" || ctx.mode === "low_mood" || ctx.mode === "sick";
  const skip = new Set([...ctx.notNow, ...(ctx.cooldown ?? [])]);
  const open = items.filter((i) =>
    !i.deleted_at && !i.someday && (i.status === "active" || i.status === "doing") && !skip.has(i.id));

  const tasks = open
    .filter((i) => TASK_TYPES.has(i.type) && i.type !== "idea")
    .filter((i) => !lighter || isLight(i))
    // On vacation a chore is only offered when it is due. Otherwise it's time for something from the Joy lists.
    .filter((i) => ctx.mode !== "away" || i.pillar === "joy" || (!!i.due_date && i.due_date <= ctx.today))
    .map((i) => ({ i, ...scoreTask(i, ctx) }))
    .sort((a, b) => b.score - a.score || a.i.created_at.localeCompare(b.i.created_at));

  if (tasks.length) {
    // Now and then offer a close runner-up, so it can learn more than one kind of thing you like.
    const explore = (ctx.explore ?? 1) < EXPLORE_RATE && tasks.length > 1 && tasks[1].score >= tasks[0].score - 15;
    const best = explore ? tasks[1] : tasks[0];
    const reasons = explore ? [...best.reasons.slice(0, 1), "trying something a little different"] : best.reasons;
    return {
      item: best.i, minutes: Math.min(estimateMinutes(best.i), ctx.minutesFree ?? Infinity), score: best.score,
      why: reasons.slice(0, 2).join(", ") || "next on your list", kind: "task", lighter, reasons,
      firstStep: best.i.fit?.first_step ?? null, features: featuresOf(best.i, "task", ctx), explore,
    };
  }

  const sit = ctx.situation ?? NO_SITUATION;
  const joy = open
    .filter((i) => i.type === "list_item" && i.list && ["watch", "songs", "read", "food", "travel"].includes(i.list))
    .filter((i) => ctx.minutesFree == null || estimateMinutes(i) <= ctx.minutesFree)
    .filter((i) => !(ctx.energy === "low" && i.fit?.energy === "high"))
    .map((i) => {
      let s = i.status === "doing" ? 15 : 0;
      const reasons: string[] = i.status === "doing" ? ["you're partway through"] : [];
      const w = i.fit?.with?.toLowerCase();
      if (sit.company.length && w && sit.company.some((c) => w.includes(c.toLowerCase()))) { s += 12; reasons.push(`one for you and ${i.fit!.with}`); }
      if (sit.headphones && i.list === "songs") { s += 6; reasons.push("your headphones are in"); }
      if (ctx.partOfDay === "night" && i.list === "watch" && estimateMinutes(i) > 60) s -= 10;
      if (sit.place && sit.place !== "out" && (i.list === "food" || i.list === "travel")) s -= 5;
      if (ctx.taste && ctx.partOfDay) s += tasteBoost(ctx.taste, featuresOf(i, "joy", ctx)).points;
      return { i, s, reasons };
    })
    .sort((a, b) => b.s - a.s || a.i.created_at.localeCompare(b.i.created_at));
  if (!joy.length) return null;
  const j = joy[0];
  const reasons = j.reasons.length ? j.reasons : [ctx.mode === "away" ? "you're on vacation" : "your focus items are done; something for the tank"];
  return {
    item: j.i, minutes: estimateMinutes(j.i), score: j.s, kind: "joy", lighter, reasons, firstStep: null,
    why: reasons.slice(0, 2).join(", "), features: featuresOf(j.i, "joy", ctx), explore: false,
  };
}

/** A best guess at energy right now, from what is known, and where the guess came from. */
export function guessEnergy(x: {
  dayMode: string | null; mode: ModeKind | null; hour: number; notNowsToday: number; mood: string | null;
  /** From earlier taps on the energy fact at this time of day: +1 they usually say higher, -1 lower. */
  correction: number;
}): { energy: "low" | "medium" | "high"; from: string } {
  let level = 1; // medium
  let from = "a usual day";
  if (x.dayMode === "recover") { level = 0; from = "your health score"; }
  else if (x.dayMode === "push") { level = 2; from = "your health score"; }
  if (x.mode === "sick" || x.mode === "low_mood" || x.mode === "mvd") { level = 0; from = "your tough-day mode"; }
  else if (x.mood === "low" || x.mood === "a bit low") { level = Math.min(level, 0); from = "today's journal"; }
  if (x.hour >= 22 || x.hour < 6) { level = Math.min(level, 0); from = "how late it is"; }
  else if (x.hour >= 14 && x.hour < 16 && level === 1 && x.dayMode == null) { level = 1; from = "the afternoon dip"; }
  if (x.notNowsToday >= 3) { level = Math.min(level, 0); from = "today's skips"; }
  level = Math.max(0, Math.min(2, level + x.correction));
  if (x.correction) from = "how you usually feel at this hour";
  return { energy: (["low", "medium", "high"] as const)[level], from };
}

/** Words that matter in a title, for spotting the same thing said again. */
export function keyWords(text: string): string[] {
  const STOP = new Set(["the", "and", "for", "with", "that", "this", "from", "have", "make", "need", "want", "call", "kal", "aaj", "karna", "karo", "bhi", "about", "some", "into", "then", "than", "work"]);
  return [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4 && !STOP.has(w)))];
}

/** How many of the recent captures came back to each item's words (two shared words, or one rare long one). */
export function echoCounts(items: Item[], recentTexts: string[]): Record<string, number> {
  const said = recentTexts.map((t) => new Set(keyWords(t)));
  const out: Record<string, number> = {};
  for (const i of items) {
    const words = keyWords(i.title);
    if (!words.length) continue;
    let n = 0;
    for (const s of said) {
      const shared = words.filter((w) => s.has(w));
      if (shared.length >= 2 || shared.some((w) => w.length >= 7)) n++;
    }
    // The capture that made the item says its words too; only count the times after that.
    if (n > 1) out[i.id] = n - 1;
  }
  return out;
}
