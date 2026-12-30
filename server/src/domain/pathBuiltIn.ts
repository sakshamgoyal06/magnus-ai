import type { PlanDraft, PlanStep, PlanTrack, Question } from "../ai/path.js";

/** A plain, honest plan for when Magnus can't be reached. Everything in it can be edited, and it can be locked in as it is. */

export const BUILT_IN_QUESTIONS: Question[] = [
  { q: "Where are you starting from?", options: ["From zero", "Started, then stopped", "Already going", "Nearly there"] },
  { q: "What stopped you before?", options: ["No time", "Too big, no first step", "Lost interest", "Never tried"] },
];

/** "Read 12 books" is 12 of something. Years and dates aren't counts. */
export function countIn(title: string): { n: number; before: string; after: string } | null {
  const m = title.match(/^(.*?)\b(\d{1,3})\b(?!\s*(?:am|pm|:|st|nd|rd|th|%|days?|weeks?|months?|years?|hours?|hrs?|min))\s+(\p{L}.*)$/iu);
  const n = Number(m?.[2]);
  return m && n >= 3 ? { n, before: m[1]!, after: m[3]! } : null;
}

/** Which of their lists the things counted belong on. */
const LIST_OF: [RegExp, string][] = [
  [/\b(poems?|poetry|kavitas?|ghazals?|nazms?|shayaris?)\b/i, "poetry"], [/\b(stories|story|kahaniya?n?)\b/i, "stories"], [/\b(books?|novels?|kitabe?i?n?)\b/i, "read"],
  [/\b(films?|movies?)\b/i, "watch"], [/\bsongs?\b/i, "songs"], [/\b(countries|cities|places)\b/i, "travel"], [/\b(recipes?|dishes)\b/i, "food"],
];
const EXERCISE = /\b(run|running|jog|walk|gym|workout|exercise|swim|cycle|cycling|yoga|train|round|lap|5k|10k|marathon|weight)\b/i;
const first = (n: number, unit: string) => (n === 1 ? unit.replace(/ies\b/, "y").replace(/s\b/, "") : unit);

/** The number in the goal, ready to count: finished things on a list, or logs that add up. */
export function trackIn(title: string): { track: PlanTrack; n: number } | null {
  const c = countIn(title);
  if (!c) return null;
  const unit = c.after.split(/\s+/).slice(0, 2).join(" ").toLowerCase();
  const list = LIST_OF.find(([re]) => re.test(c.after))?.[1] ?? null;
  const one = list ? c.after.split(/\s+/)[0]!.toLowerCase() : unit;
  return { n: c.n, track: { id: list ?? "count", kind: list ? "count" : "total", label: `${one[0]!.toUpperCase()}${one.slice(1)}${list ? " finished" : ""}`, unit: one, list, from: null, health: null } };
}

export function builtInPlan(g: { title: string; measure?: string | null; milestones?: string[]; action?: string | null; small?: string | null; obstacle?: { if: string; then: string } | null }, pace: { sessions: number; minutes: number }, pillar = ""): PlanDraft {
  const count = trackIn(g.title);
  const theirs = (g.milestones ?? []).filter((m) => m.trim());
  const exercise = pillar === "health" && EXERCISE.test(`${g.title} ${g.action ?? ""}`);
  // A number in the goal says more than milestones typed before it could be measured.
  const at = count ? [...new Set([1, Math.ceil(count.n / 3), Math.ceil((count.n * 2) / 3), count.n])] : [];
  const titles = count ? at.map((n) => (n === count.n ? g.title : `${n === 1 ? "First" : n} ${first(n, count.track.unit)} ${count.track.list ? "finished" : "done"}`))
    : theirs.length ? theirs
    : exercise ? ["A third of the way without stopping", "Two thirds without stopping", g.title]
    : ["A first version exists", "Halfway: someone else has seen it", g.title];
  const work = Math.max(titles.length * 2, Math.floor(pace.sessions * 0.8));
  // The first stretch is short whatever the goal: about three weeks of a normal pace.
  const early = Math.max(2, Math.min(12, Math.ceil(work / titles.length)));
  const rest = Math.max(1, Math.floor((work - early) / Math.max(1, titles.length - 1)));
  const steps: PlanStep[] = [
    { title: "Write down what finished looks like, and the first three things it needs", minutes: Math.min(15, pace.minutes), times: 1 },
    { title: g.action?.trim() || `Work on: ${g.title}`, minutes: pace.minutes, times: early - 1 },
  ];
  return {
    milestones: titles.map((title, i) => ({ title, proof: i === titles.length - 1 ? g.measure ?? "" : "", sessions: i ? rest : early, steps: i ? [] : steps,
      measure: count ? { track: count.track.id, at: at[i]! } : null })),
    tracks: count ? [count.track] : [], byWorkout: exercise, doneMeans: g.measure ?? "",
    small: g.small?.trim() || "Open it and do two minutes",
    obstacles: [...(g.obstacle ? [g.obstacle] : []), { if: "the day runs away from me", then: "do the small one before bed" }, { if: "I don't know where to start", then: "set a timer for ten minutes and begin badly" }, { if: "I miss two days", then: "do the small one the very next morning" }].slice(0, 3),
  };
}

export const builtInNext = (milestone: string, pace: { sessions: number; minutes: number }): PlanStep[] => [
  { title: `Write down the first three things needed for: ${milestone}`, minutes: Math.min(15, pace.minutes), times: 1 },
  { title: `Work on: ${milestone}`, minutes: pace.minutes, times: Math.max(1, Math.min(20, pace.sessions - 1)) },
];
