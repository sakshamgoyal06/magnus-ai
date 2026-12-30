import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { TRACK_KINDS, type Measure, type TrackKind } from "../domain/pathPlan.js";

/**
 * Breaking a goal down. Claude writes the words: a couple of questions, the milestones, the steps to the
 * first one, the small version, what could get in the way. Code owns everything that has to add up: dates,
 * spare days, whether it fits (domain/pathPlan.ts). Each call has a built-in answer (domain/pathBuiltIn.ts),
 * so the journey never stops because Claude is slow or down.
 */

export interface GoalInput {
  pillar: string; title: string; why?: string | null; measure?: string | null; today: string; by: string;
  /** Lines about them from their profile. */
  context?: string[];
  /** Milestones, steady action, minimum and fail-safe they already chose for it (the New Year journey). */
  already?: string[];
  /** What happened with it so far, or with the goal it grew from. */
  history?: string[];
  /** The lists they keep: finished things on one can be counted. */
  lists?: { slug: string; name: string }[];
}
export interface PlanInput extends GoalInput {
  answers: { q: string; a: string }[]; daysPerWeek: number; minutes: number;
  /** Goal days between today and the date. */
  sessions: number;
  /** What they'd like different about the last version. */
  feedback?: string | null;
}
export interface NextInput extends GoalInput {
  milestone: { title: string; proof: string | null }; reached: string[]; done: string[]; missedNote: string | null; /** Changes they made to the plan, with why. */ changed: string[];
  daysPerWeek: number; minutes: number; sessions: number; feedback?: string | null;
}
export interface SplitInput { goal: string; milestone: string; step: string; minutes: number; times: number; reason?: string | null; small?: string | null }

export interface Question { q: string; options: string[] }
export interface PlanStep { title: string; minutes: number; times: number }
export interface PlanTrack { id: string; kind: TrackKind; label: string; unit: string; list: string | null; from: number | null; health: "weight" | null }
export interface PlanDraft {
  milestones: { title: string; proof: string; sessions: number; steps: PlanStep[]; measure?: Measure | null; side?: boolean }[];
  tracks?: PlanTrack[]; byWorkout?: boolean; doneMeans?: string;
  small: string; obstacles: { if: string; then: string }[];
}
export interface CoachOut<T> { out: T | null; model: string | null; usage: { input: number; output: number } | null }
export interface PathCoach {
  questions(i: GoalInput): Promise<CoachOut<Question[]>>;
  plan(i: PlanInput): Promise<CoachOut<PlanDraft>>;
  next(i: NextInput): Promise<CoachOut<PlanStep[]>>;
  split(i: SplitInput): Promise<CoachOut<PlanStep[]>>;
}

const str = { type: "string" };
const obj = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const arr = (items: unknown, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
const STEP = obj({
  title: { ...str, description: "Starts with a verb. Names the actual thing. Under 12 words." },
  minutes: { type: "integer", description: "One go, never more than the time they have." },
  times: { type: "integer", description: "How many goes. 1 for a one-off; more for practice or volume (\"Read 20 pages\", 12)." },
});
const tool = (name: string, description: string, properties: Record<string, unknown>) =>
  ({ name, description: `${description} Call exactly once.`, strict: true, input_schema: obj(properties) as { type: "object" } });

const ASK = tool("ask", "Ask what you need to plan this well.", {
  questions: arr(obj({ q: { ...str, description: "One short question." }, options: arr(str, "3 or 4 short answers that cover the likely cases, under 6 words each.") }), "2 or 3 questions."),
});
const PLAN = tool("plan", "The path.", {
  done_means: { ...str, description: "The moment the goal is done, as one plain fact that is true or not, under 16 words: \"I run one full round without stopping\"." },
  tracks: arr(obj({
    key: { ...str, description: "Short id, a-z only: \"poems\", \"rounds\", \"saved\"." },
    kind: { type: "string", enum: [...TRACK_KINDS], description: "count: finished things on one of their lists. best: the most in one go. total: adds up. latest: the newest reading." },
    label: { ...str, description: "What it is, under 5 words: \"Rounds without stopping\"." },
    unit: { ...str, description: "One or two words: \"poems\", \"rounds\", \"₹\", \"kg\"." },
    list: { ...str, description: "count only: the slug of the list, from the ones given. Empty for the others." },
    weight: { type: "boolean", description: "True only for their body weight in kg." },
  }), "0 to 3 numbers the milestones are measured by. Empty when nothing honest can be counted."),
  by_workout: { type: "boolean", description: "True when the daily step is exercise, so a recorded workout is that day's step." },
  milestones: arr(obj({
    title: { ...str, description: "A state that is true or not, under 9 words: \"First two poems finished\"." },
    measure: { ...str, description: "The key of the track that shows it, or empty when only they can say." },
    at: { type: "number", description: "With measure: the number that makes it true. 0 without one." },
    alongside: { type: "boolean", description: "True when it runs next to the others and needs no daily step of its own (saving up while planning the trip). Never the last one." },
    proof: { ...str, description: "How they'll know, something they can point at, under 14 words." },
    sessions: { type: "integer", description: "Goes this milestone takes. For the first one, the total of its steps' times." },
    steps: arr(STEP, "Only for the FIRST milestone: 3 to 7 steps in order. Empty for the others."),
  }), "3 to 5, in order. The last one is the goal itself."),
  small: { ...str, description: "The two-minute version of a day's work that still counts, under 10 words, starts with a verb. It has to make sense on any day of the plan." },
  obstacles: arr(obj({ if: { ...str, description: "What will most likely get in the way, under 9 words, no leading \"if\"." }, then: { ...str, description: "What they'll do, under 12 words, starts with a verb, no \"I will\"." } }), "3, likeliest first, specific to them."),
});
const STEPS = tool("steps", "The steps.", { steps: arr(STEP) });

const RULES = `How a path works in LifeOS:
- They work on the goal on set days, one step per day, each step fitting the minutes they have. The steps are a queue: a missed day moves nothing, the same step is there next time.
- So a step is one sitting's work. If it can't be finished in one go, break it up or give it "times".
- Order matters. Each step makes the next one possible.

What makes a step good:
- Someone tired can start it without deciding anything: "List 10 people who run a small clinic", not "Do market research". Name the thing, the number, the place it's written down.
- It ends. They can tell at the end of the sitting whether it's done.
- It is theirs to do. Never a step that waits on another person or on luck ("Get 5 replies"); the step is the part they control ("Message 5 people").
- The very first step takes 15 minutes or less, needs nothing they don't have, and leaves something visible behind.
- Volume and practice goals (books, poems, running, languages) are mostly one repeated step with "times", growing a little every so often: "Walk 1 round" 4 times, then "Run half a round, walk the rest" 6 times. Don't dress repetition up as fake variety.
- Building goals (a product, a job, a move) are mostly different steps, once each. Put the risky, telling thing early: talk to a user before building, apply before the CV is perfect.

Use only what you're told. Never invent names, numbers or facts about them. For health goals stay gentle, build up slowly, and give no medical or diet prescriptions. Write in the language of the goal (Hinglish gets Hinglish). Plain words, no emoji, no pep talk, no full stops at the end of titles.`;

const ASK_SYSTEM = `You help someone turn a goal into a path of small daily steps. Before planning, ask 2 or 3 questions whose answers would change the plan: where they are starting from, what they've already got or tried, which of two very different routes they mean, what has stopped them before. Each comes with 3 or 4 tap answers in their words. Don't ask about days, time or the date: they set those themselves. Don't ask what they've already told you. Write in the language of the goal. No emoji.`;
const PLAN_SYSTEM = `You break someone's goal into a path that carries them all the way to it: milestones, and small daily steps to the first milestone.

${RULES}

Milestones:
- 3 to 5. Each is a state you can check, not an activity. Reaching it should feel like something. The last one is the goal, true.
- The first is close: about two to four weeks away at their pace, because an early win is what keeps people going. Later ones can be bigger.
- "sessions" is an honest count of sittings. You're told how many they have before their date. Aim to use about four fifths of them, leaving room for bad weeks. If the goal honestly needs more than they have, say so by giving the true count; the app tells them and offers a later date or more days. Never squeeze numbers to make it look possible.
- If they already chose milestones for this goal, keep their meaning and order, but make each checkable and put a closer first one before them if theirs is far away. If they plainly belong to a different goal (gym and weight for a goal about running one round), go by the goal's title and steady action and leave them out.
- Every goal gets milestones and daily steps, even one that ends in a plain yes or no. "Run one full round" goes a third, a half, three quarters, the whole. "Travel to Europe" goes money saved (alongside), dates and route fixed, visa in hand, tickets booked, there.

Numbers:
- Where a milestone can be counted honestly, measure it, so what they log says where they are. Writing 12 poems: a count on their poetry list, at 1, 4, 8, 12. Reading: a count on the read list. A distance: best. Money saved: total. Weight or monthly income: latest.
- Use the same track for milestones that climb the same number. A count needs a list from "Lists they keep".
- Don't invent a number for something that is really a yes or no (visa in hand). Leave measure empty.
- The last milestone is the goal, in the same words or plainer. Its measure is the goal's own number.
- Only the first milestone gets steps. The next ones are planned when they get there, from how it really went.

If you're told what happened before, build the plan around it: what slipped gets smaller or moves.`;
const NEXT_SYSTEM = `Someone has reached a milestone on their goal. Write the steps to the next one: 3 to 8, in order, adding up to about the number of sittings you're given or fewer if it needs less.

${RULES}

You're told what they actually did on the way here and how often they turned up. Plan from that, not from the original idea: if steps slipped, make these smaller; if they flew through, let them stretch.`;
const SPLIT_SYSTEM = `Someone is stuck on one step of their path. Replace it with 2 to 4 easier ones that get to the same place. The first takes 10 minutes or less and is almost impossible to say no to. If the step repeats, make the repeated part lighter rather than adding ceremony. If they said what's in the way, deal with exactly that.

${RULES}`;

const line = (n: number) => z.string().trim().min(1).max(n);
const StepOut = z.object({ title: line(200), minutes: z.number().int(), times: z.number().int() });
const QuestionsOut = z.object({ questions: z.array(z.object({ q: line(200), options: z.array(line(80)).min(2) })).min(1) });
const PlanOut = z.object({
  milestones: z.array(z.object({ title: line(200), proof: z.string().max(300), sessions: z.number().int(), steps: z.array(StepOut),
    measure: z.string().max(60).default(""), at: z.number().default(0), alongside: z.boolean().default(false) })).min(1),
  done_means: z.string().max(300).default(""), by_workout: z.boolean().default(false),
  tracks: z.array(z.object({ key: line(60), kind: z.enum(TRACK_KINDS), label: line(100), unit: z.string().max(40), list: z.string().max(60), weight: z.boolean() })).default([]),
  small: line(200), obstacles: z.array(z.object({ if: line(200), then: line(200) })),
});
const StepsOut = z.object({ steps: z.array(StepOut).min(1) });

const strip = (s: string) => s.trim().replace(/\s+/g, " ").replace(/[.。]+$/, "");
const between = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));

export const cleanSteps = (xs: PlanStep[], minutes: number, most = 8): PlanStep[] =>
  xs.map((s) => ({ title: strip(s.title), minutes: between(s.minutes, 2, Math.max(5, minutes)), times: between(s.times, 1, 100) })).filter((s) => s.title).slice(0, most);

/** Hold the answer to the rules it was given: the first milestone has steps, the first step is short, counts add up. Null: unusable. */
export function cleanPlan(given: z.input<typeof PlanOut>, minutes: number, lists: string[] = []): PlanDraft | null {
  const p = PlanOut.parse(given);
  const tracks: PlanTrack[] = p.tracks.filter((t, i) => (t.kind !== "count" || lists.includes(t.list)) && p.tracks.findIndex((x) => x.key === t.key) === i).slice(0, 3)
    .map((t) => ({ id: t.key.slice(0, 40), kind: t.kind, label: strip(t.label).slice(0, 80), unit: t.unit.trim().slice(0, 30), list: t.kind === "count" ? t.list : null, from: null, health: t.weight && t.kind === "latest" ? "weight" : null }));
  // The path starts on the first one, so that one can't be the one alongside.
  const lead = p.milestones.slice(0, 6);
  const start = Math.max(0, lead.findIndex((m) => !m.alongside));
  const milestones = [lead[start]!, ...lead.filter((_, i) => i !== start)].map((m, i) => {
    const steps = i === 0 ? cleanSteps(m.steps, minutes) : [];
    return { title: strip(m.title), proof: strip(m.proof), sessions: steps.length ? steps.reduce((s, x) => s + x.times, 0) : between(m.sessions, 1, 400), steps,
      measure: tracks.some((t) => t.id === m.measure.slice(0, 40)) && m.at > 0 ? { track: m.measure.slice(0, 40), at: m.at } : null, side: m.alongside && i > 0 && i < lead.length - 1 };
  });
  const first = milestones[0]?.steps[0];
  if (!first) return null;
  first.minutes = Math.min(first.minutes, 15);
  return {
    milestones, tracks: tracks.filter((t) => milestones.some((m) => m.measure?.track === t.id)), byWorkout: p.by_workout, doneMeans: strip(p.done_means), small: strip(p.small),
    obstacles: p.obstacles.slice(0, 3).map((o) => ({ if: strip(o.if).replace(/^if\s+/i, ""), then: strip(o.then).replace(/^(then\s+)?(i'?ll|i will)\s+/i, "") })),
  };
}

const describeGoal = (i: GoalInput) => [
  `Today is ${i.today}. They want it done by ${i.by}.`, `Pillar: ${i.pillar}`, `Goal: ${i.title}`,
  i.why ? `Why it matters: ${i.why}` : "", i.measure ? `How they'll know: ${i.measure}` : "",
  ...(i.already ?? []).map((a) => `Already chosen: ${a}`), ...(i.context ?? []).map((c) => `About them: ${c}`), ...(i.history ?? []).map((h) => `What happened: ${h}`),
];
const pacing = (i: { daysPerWeek: number; minutes: number; sessions: number }) => `They have ${i.minutes} minutes, ${i.daysPerWeek} days a week: ${i.sessions} sittings before the date.`;
export const describePlan = (i: PlanInput) => [
  ...describeGoal(i), i.lists?.length ? `Lists they keep: ${i.lists.map((l) => `${l.slug} (${l.name})`).join(", ")}` : "", ...i.answers.map((a) => `Asked "${a.q}", they said: ${a.a}`), pacing(i), i.feedback ? `They saw a first version and asked for this change: ${i.feedback}` : "",
].filter(Boolean).join("\n");
export const describeNext = (i: NextInput) => [
  ...describeGoal(i), `Reached so far: ${i.reached.join("; ")}`, i.done.length ? `What they did on the way: ${i.done.join("; ")}` : "", i.missedNote ?? "",
  ...i.changed.map((c) => `They changed the plan: ${c}`),
  `Next milestone: ${i.milestone.title}${i.milestone.proof ? ` (they'll know because: ${i.milestone.proof})` : ""}`, pacing(i), i.feedback ? `They asked for this change: ${i.feedback}` : "",
].filter(Boolean).join("\n");
export const describeSplit = (i: SplitInput) => [
  `Goal: ${i.goal}`, `Milestone: ${i.milestone}`, `The step they're stuck on: ${i.step} (${i.minutes} minutes${i.times > 1 ? `, ${i.times} more times` : ""})`,
  i.small ? `Their small version for bad days: ${i.small}` : "", i.reason ? `What's in the way: ${i.reason}` : "",
].filter(Boolean).join("\n");

export class ClaudePathCoach implements PathCoach {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string; effort: "low" | "medium" | "high" }) {
    this.client = new Anthropic({ ...(opts.apiKey ? { apiKey: opts.apiKey } : {}), timeout: 50_000, maxRetries: 1 });
  }

  private async call(system: string, t: ReturnType<typeof tool>, text: string, maxTokens: number) {
    const haiku = this.opts.model.startsWith("claude-haiku");
    const response = await this.client.beta.messages.create({
      model: this.opts.model,
      max_tokens: maxTokens,
      ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      output_config: { effort: this.opts.effort },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      tools: [t],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: `${text}\n\nCall ${t.name} now.` }],
    });
    const block = response.stop_reason === "refusal" ? undefined : response.content.find((b) => b.type === "tool_use");
    return { input: block?.type === "tool_use" ? block.input : null, model: response.model as string, usage: { input: response.usage.input_tokens, output: response.usage.output_tokens } };
  }

  async questions(i: GoalInput) {
    const r = await this.call(ASK_SYSTEM, ASK, describeGoal(i).filter(Boolean).join("\n"), 1500);
    const p = QuestionsOut.safeParse(r.input);
    return { out: p.success ? p.data.questions.slice(0, 3).map((x) => ({ q: x.q.trim(), options: [...new Set(x.options.map(strip))].slice(0, 4) })) : null, model: r.model, usage: r.usage };
  }
  async plan(i: PlanInput) {
    const r = await this.call(PLAN_SYSTEM, PLAN, describePlan(i), 6000);
    const p = PlanOut.safeParse(r.input);
    return { out: p.success ? cleanPlan(p.data, i.minutes, (i.lists ?? []).map((l) => l.slug)) : null, model: r.model, usage: r.usage };
  }
  async next(i: NextInput) {
    const r = await this.call(NEXT_SYSTEM, STEPS, describeNext(i), 4000);
    const p = StepsOut.safeParse(r.input);
    return { out: p.success ? cleanSteps(p.data.steps, i.minutes) : null, model: r.model, usage: r.usage };
  }
  async split(i: SplitInput) {
    const r = await this.call(SPLIT_SYSTEM, STEPS, describeSplit(i), 1500);
    const p = StepsOut.safeParse(r.input);
    return { out: p.success ? cleanSteps(p.data.steps, i.minutes, 4) : null, model: r.model, usage: r.usage };
  }
}

/** Haiku for the questions and for splitting a step; the smart model writes the plan and each new stretch. */
export class RoutedPathCoach implements PathCoach {
  constructor(private tiers: { fast: PathCoach; smart: PathCoach }) {}
  questions(i: GoalInput) { return this.tiers.fast.questions(i); }
  split(i: SplitInput) { return this.tiers.fast.split(i); }
  plan(i: PlanInput) { return this.tiers.smart.plan(i); }
  next(i: NextInput) { return this.tiers.smart.next(i); }
}
