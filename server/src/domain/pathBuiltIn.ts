import type { PlanDraft, PlanStep, Question } from "../ai/path.js";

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

export function builtInPlan(g: { title: string; measure?: string | null; milestones?: string[]; action?: string | null; small?: string | null; obstacle?: { if: string; then: string } | null }, pace: { sessions: number; minutes: number }): PlanDraft {
  const count = countIn(g.title);
  const theirs = (g.milestones ?? []).filter((m) => m.trim());
  const titles = theirs.length ? theirs
    : count ? [...new Set([1, Math.ceil(count.n / 3), Math.ceil((count.n * 2) / 3), count.n])].map((n) => `${n} of ${count.n} ${count.after}`)
    : ["A first version exists", "Halfway: someone else has seen it", g.title];
  const work = Math.max(titles.length * 2, Math.floor(pace.sessions * 0.8));
  // The first stretch is short whatever the goal: about three weeks of a normal pace.
  const first = Math.max(2, Math.min(12, Math.ceil(work / titles.length)));
  const rest = Math.max(1, Math.floor((work - first) / Math.max(1, titles.length - 1)));
  const steps: PlanStep[] = [
    { title: "Write down what finished looks like, and the first three things it needs", minutes: Math.min(15, pace.minutes), times: 1 },
    { title: g.action?.trim() || `Work on: ${g.title}`, minutes: pace.minutes, times: first - 1 },
  ];
  return {
    milestones: titles.map((title, i) => ({ title, proof: i === titles.length - 1 ? g.measure ?? "" : "", sessions: i ? rest : first, steps: i ? [] : steps })),
    small: g.small?.trim() || "Open it and do two minutes",
    obstacles: [...(g.obstacle ? [g.obstacle] : []), { if: "the day runs away from me", then: "do the small one before bed" }, { if: "I don't know where to start", then: "set a timer for ten minutes and begin badly" }, { if: "I miss two days", then: "do the small one the very next morning" }].slice(0, 3),
  };
}

export const builtInNext = (milestone: string, pace: { sessions: number; minutes: number }): PlanStep[] => [
  { title: `Write down the first three things needed for: ${milestone}`, minutes: Math.min(15, pace.minutes), times: 1 },
  { title: `Work on: ${milestone}`, minutes: pace.minutes, times: Math.max(1, Math.min(20, pace.sessions - 1)) },
];
