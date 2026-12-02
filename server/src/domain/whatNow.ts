import { daysBetween } from "./time.js";
import type { Item, ModeKind, Pillar } from "./types.js";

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
}

export interface Pick {
  item: Item;
  minutes: number;
  score: number;
  why: string;
  kind: "task" | "joy";
  lighter: boolean;
}

const TASK_TYPES = new Set(["todo", "follow_up", "waiting_on", "idea"]);
const DEFAULT_MINUTES = 25;

export function estimateMinutes(item: Item): number {
  return item.fit?.minutes ?? (item.type === "follow_up" || item.type === "waiting_on" ? 10 : DEFAULT_MINUTES);
}

function scoreTask(item: Item, ctx: WhatNowContext): { score: number; reasons: string[] } {
  let score = 0;
  const reasons: string[] = [];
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
      if (rank === 0) reasons.push(`${item.pillar[0].toUpperCase()}${item.pillar.slice(1)} is rank 1`);
    }
  }
  if (item.status === "doing") { score += 10; reasons.push("already started"); }
  const minutes = estimateMinutes(item);
  if (ctx.minutesFree != null && minutes > ctx.minutesFree) score -= 30;
  else if (ctx.minutesFree != null) reasons.push(`fits the ${ctx.minutesFree} min before your next event`);
  const energy = item.fit?.energy;
  if (ctx.energy === "low" && energy === "high") score -= 20;
  if (ctx.energy === "high" && energy === "high") score += 5;
  return { score, reasons };
}

function isLight(item: Item): boolean {
  return estimateMinutes(item) <= 15 || item.fit?.energy === "low";
}

/**
 * Exactly one thing to do now. Paused, someday and done items are never picked.
 * After two Not nows, or on a minimum viable / low mood / sick day, only light picks are offered.
 * When no task is left, a Joy list item that fits the free time is offered instead.
 */
export function whatNow(items: Item[], ctx: WhatNowContext): Pick | null {
  const lighter = ctx.notNow.length >= 2 || ctx.mode === "mvd" || ctx.mode === "low_mood" || ctx.mode === "sick";
  const open = items.filter((i) =>
    !i.deleted_at && !i.someday && (i.status === "active" || i.status === "doing") && !ctx.notNow.includes(i.id));

  const tasks = open
    .filter((i) => TASK_TYPES.has(i.type) && i.type !== "idea")
    .filter((i) => !lighter || isLight(i))
    .map((i) => ({ i, ...scoreTask(i, ctx) }))
    .sort((a, b) => b.score - a.score || a.i.created_at.localeCompare(b.i.created_at));

  if (tasks.length) {
    const best = tasks[0];
    return {
      item: best.i, minutes: Math.min(estimateMinutes(best.i), ctx.minutesFree ?? Infinity), score: best.score,
      why: best.reasons.slice(0, 2).join(", ") || "next on your list", kind: "task", lighter,
    };
  }

  const joy = open
    .filter((i) => i.type === "list_item" && i.list && ["watch", "songs", "read", "food", "travel"].includes(i.list))
    .filter((i) => ctx.minutesFree == null || estimateMinutes(i) <= ctx.minutesFree)
    .filter((i) => !(ctx.energy === "low" && i.fit?.energy === "high"))
    .sort((a, b) => (b.status === "doing" ? 1 : 0) - (a.status === "doing" ? 1 : 0) || a.created_at.localeCompare(b.created_at));
  if (!joy.length) return null;
  const j = joy[0];
  return {
    item: j, minutes: estimateMinutes(j), score: 0, kind: "joy", lighter,
    why: j.status === "doing" ? "you're partway through" : "your focus items are done; something for the tank",
  };
}
