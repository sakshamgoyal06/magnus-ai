import type { PartOfDay } from "./joy.js";

/**
 * What What now learns from taps, with no question asked. Each pick is described by a few
 * features (pillar at this time of day, size for this energy, kind of thing, Joy list alone or with
 * someone). A tap on Do it counts as a yes for each of its features, Not now as a no. A finished
 * Pomodoro is a stronger yes, a stopped one a weak no. Plain counting, no model call.
 */

export type Size = "short" | "medium" | "long";
export type Effort = "low" | "medium" | "high";

export interface PickFeatures {
  kind: "task" | "joy";
  itemType: string | null;
  list: string | null;
  pillar: string | null;
  size: Size;
  effort: Effort;
  partOfDay: PartOfDay;
  withSomeone: boolean;
}

export interface LogRow {
  kind: "task" | "joy";
  item_type: string | null;
  list: string | null;
  pillar: string | null;
  size: Size | null;
  effort: Effort | null;
  part_of_day: PartOfDay;
  situation: { company?: string[] | null } | null;
  action: "do" | "not_now" | "done" | "closed" | null;
  finished: boolean | null;
}

export function sizeOf(minutes: number): Size {
  return minutes <= 15 ? "short" : minutes <= 45 ? "medium" : "long";
}

export function featureKeys(f: PickFeatures): string[] {
  const keys = [
    `size:${f.size}@${f.partOfDay}`,
    `effort:${f.effort}@${f.partOfDay}`,
    `kind:${f.kind === "joy" ? `joy-${f.list ?? "any"}` : f.itemType ?? "task"}@${f.partOfDay}`,
  ];
  if (f.pillar) keys.push(`pillar:${f.pillar}@${f.partOfDay}`);
  if (f.kind === "joy") keys.push(`company:${f.withSomeone ? "with" : "alone"}@${f.list ?? "any"}`);
  return keys;
}

export interface Taste {
  /** key -> [yes, no] weighted counts */
  counts: Map<string, [number, number]>;
}

/** How much each kind of tap counts. "closed" (left without tapping) is a weak no. */
function weight(r: LogRow): [number, number] {
  if (r.action === "do") return r.finished === true ? [1.5, 0] : r.finished === false ? [0.5, 0.3] : [1, 0];
  if (r.action === "not_now") return [0, 1];
  if (r.action === "closed") return [0, 0.3];
  return [0, 0];
}

export function buildTaste(rows: LogRow[]): Taste {
  const counts = new Map<string, [number, number]>();
  for (const r of rows) {
    const [yes, no] = weight(r);
    if (!yes && !no) continue;
    const keys = featureKeys({
      kind: r.kind, itemType: r.item_type, list: r.list, pillar: r.pillar, size: r.size ?? "medium", effort: r.effort ?? "medium",
      partOfDay: r.part_of_day, withSomeone: !!r.situation?.company?.length,
    });
    for (const k of keys) {
      const c = counts.get(k) ?? [0, 0];
      counts.set(k, [c[0] + yes, c[1] + no]);
    }
  }
  return { counts };
}

export const emptyTaste = (): Taste => ({ counts: new Map() });

/**
 * Score points for a pick from what was learned: each feature adds up to ±8, and only once there
 * is some evidence (a single tap moves it a little, ten taps a lot).
 */
export function tasteBoost(t: Taste, f: PickFeatures): { points: number; liked: string | null; disliked: string | null } {
  let points = 0;
  let best: [string, number] | null = null;
  let worst: [string, number] | null = null;
  for (const k of featureKeys(f)) {
    const c = t.counts.get(k);
    if (!c) continue;
    const n = c[0] + c[1];
    const lean = (c[0] + 1) / (n + 2) - 0.5; // -0.5..0.5, starts at 0
    const sure = Math.min(1, n / 6);
    const p = 16 * lean * sure;
    points += p;
    if (!best || p > best[1]) best = [k, p];
    if (!worst || p < worst[1]) worst = [k, p];
  }
  return {
    points: Math.round(points),
    liked: best && best[1] >= 3 ? best[0] : null,
    disliked: worst && worst[1] <= -3 ? worst[0] : null,
  };
}

/** Plain words for a feature key, for the why line and the weekly summary. */
export function describeKey(key: string): string {
  const [what, when] = key.split("@");
  const [kind, value] = what.split(":");
  const at = when === "night" ? "late at night" : `in the ${when}`;
  if (kind === "size") return `${value} things ${at}`;
  if (kind === "effort") return `${value}-effort things ${at}`;
  if (kind === "pillar") return `${value[0].toUpperCase()}${value.slice(1)} things ${at}`;
  if (kind === "kind") return `${value.replace("joy-", "").replace("_", " ")} ${at}`;
  if (kind === "company") return `${when} picks ${value === "with" ? "with someone" : "on your own"}`;
  return key;
}

/** The biggest learned leanings, for the weekly summary. */
export function strongestLeanings(t: Taste, n = 6): { key: string; text: string; yes: number; no: number; lean: number }[] {
  return [...t.counts.entries()]
    .filter(([, c]) => c[0] + c[1] >= 3)
    .map(([key, c]) => ({ key, text: describeKey(key), yes: c[0], no: c[1], lean: (c[0] + 1) / (c[0] + c[1] + 2) - 0.5 }))
    .sort((a, b) => Math.abs(b.lean) - Math.abs(a.lean))
    .slice(0, n);
}
