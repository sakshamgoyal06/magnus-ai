import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { toolChoice, toolNudge } from "./toolChoice.js";
import type { ReviewInput, ReviewOutput, Reviewer } from "../domain/goalReview.js";
import { PILLARS } from "../domain/types.js";

/**
 * The goal check's one model call. Haiku first; Sonnet only when Haiku declines or returns
 * something that doesn't validate. Code has already gathered the facts and flagged the gaps.
 */

const str = { type: "string" };
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

const GOAL_REVIEW = {
  name: "goal_review",
  description: "Write the goal check. Call exactly once.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["headline", "misaligned", "next_steps", "on_track"],
    properties: {
      headline: { ...str, description: "One honest sentence on how the last few days line up with their goals." },
      misaligned: {
        type: "array",
        description: "Up to 4 things that are not lining up with their goals, most important first. Empty if nothing is.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["pillar", "goal_id", "what", "evidence", "suggestion"],
          properties: {
            pillar: nullable({ type: "string", enum: [...PILLARS] }),
            goal_id: nullable({ ...str, description: "The goal it concerns, from the goals list, or null." }),
            what: { ...str, description: "What isn't lining up, in one plain sentence that names the specifics." },
            evidence: { ...str, description: "What in the data shows it (counts, dates, their words)." },
            suggestion: { ...str, description: "One concrete change, small enough to do this week." },
          },
        },
      },
      next_steps: {
        type: "array",
        description: "One entry for each goal with no next step linked to it.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["goal_id", "steps", "ask"],
          properties: {
            goal_id: { ...str, description: "The goal's id from the goals list." },
            steps: {
              type: "array", items: str,
              description: "1 to 3 concrete next steps, each doable in under an hour and starting with a verb. Empty only if you can't tell what the goal needs.",
            },
            ask: nullable({ ...str, description: "One short question when you need them to tell you what the next step is, or to choose." }),
          },
        },
      },
      on_track: { type: "array", items: str, description: "Up to 2 short things that are going well, only if real." },
    },
  },
} as const;

const Output = z.object({
  headline: z.string().min(1).max(600),
  misaligned: z.array(z.object({
    pillar: z.enum(PILLARS).nullable(),
    goal_id: z.string().nullable(),
    what: z.string().min(1).max(600),
    evidence: z.string().max(600),
    suggestion: z.string().max(600),
  })).max(8),
  next_steps: z.array(z.object({ goal_id: z.string(), steps: z.array(z.string().min(1).max(300)).max(5), ask: z.string().max(400).nullable() })).max(12),
  on_track: z.array(z.string().max(400)).max(4),
});

const SYSTEM = `You are Magnus, the person's chief of staff in their LifeOS app. Every few days you do a goal check: you hold what they said they want (goals, why, what matters, non-negotiables, the day they planned) up against what actually happened (tasks made and done, their schedule, focus time, journal, moments, what they told you in chat), and tell them plainly what is not lining up.

Look for things like:
- A goal with no next step, or whose pillar had no tasks, focus time or events in the window. Stress or worry moments about it with no action count as no progress.
- A non-negotiable that shows up nowhere (not planned, not done, not mentioned).
- The schedule fighting the plan: events or reminders at times that clash with their planned wake, work or shutdown times or a non-negotiable, late nights against an early wake, a week full of one pillar while the focus goal is another.
- What they say in chat or the journal contradicting the plan ("I'll start applying Monday" with nothing since), or a worry thread that matches a goal with no action.
- Overdue tasks piling up against a goal.

What counts as movement:
- A ticked habit, a workout or steps from the health app, a book or series further along, focus minutes, a done task, or their own words in the journal or chat ("read 10 pages") all count, each on its own. Check every one of these before you say a goal had no movement. If any is there, say what they did first, then what is still missing.
- No focus timer or no tick only means it wasn't logged. If their words say they did it, they did it.
- A goal with a "path" line is broken down and locked in: judge it by its milestone, step and spare days, never by having few linked tasks. If it is short of days or missed in a row, suggest opening the goal to change the plan (smaller step, fewer days, later date), not trying harder.
- Effort and result are different. Training with a flat weight is effort without the result yet, not "no movement".
- A habit's days are listed only from the day it was added ("tracked since"). Say nothing about ticks before that.
- Today has only just begun. Never count something as missed today, and don't call a habit's next reminder its only planned time: it repeats.
- Don't guess what a title means. "Series" is usually something to watch, not a book. If it isn't clear, leave it out.

Rules:
- Cover every flag in the "gaps found by code" list; they are certain. Add other findings only when the data shows them. Never invent facts.
- Be specific: name the goal, the day, the task, their words. No generic advice, no lectures, no therapy language. Warm and direct, like a friend who has their back.
- For every goal with no next step, give 1 to 3 concrete next steps that fit what you know (their situation, time, what matters to them), each doable in under an hour. If you can't tell what the goal needs, leave steps empty and ask one short question instead.
- If the person is in a life mode (sick, away, crunch, minimum viable day), go easy and say so; don't flag what the mode explains.
- Keep any Hindi or Urdu words as they wrote them. Use their language for quotes.
- If they had a goal check recently, don't repeat the same point word for word; say if it is still true.`;

export class ClaudeReviewer implements Reviewer {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string; effort: "low" | "medium" | "high" }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async review(input: ReviewInput) {
    const haiku = this.opts.model.startsWith("claude-haiku");
    const response = await this.client.beta.messages.create({
      model: this.opts.model,
      max_tokens: 6000,
      ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      output_config: { effort: this.opts.effort },
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: [GOAL_REVIEW],
      tool_choice: toolChoice(this.opts.model, "goal_review"),
      messages: [{ role: "user", content: describeReviewInput(input) + toolNudge(this.opts.model, "goal_review") }],
    });
    const usage = {
      input: response.usage.input_tokens, output: response.usage.output_tokens,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
    };
    if (response.stop_reason === "refusal") return { review: null, model: response.model, usage };
    const call = response.content.find((b) => b.type === "tool_use");
    const parsed = call ? Output.safeParse(call.input) : null;
    return { review: parsed?.success ? (parsed.data as ReviewOutput) : null, model: response.model, usage };
  }
}

export class RoutedReviewer implements Reviewer {
  constructor(private tiers: { fast: Reviewer; smart: Reviewer }) {}

  async review(input: ReviewInput) {
    const fast = await this.tiers.fast.review(input);
    if (fast.review) return fast;
    const smart = await this.tiers.smart.review(input);
    const usage = fast.usage && smart.usage
      ? { input: fast.usage.input + smart.usage.input, output: fast.usage.output + smart.usage.output, cacheRead: fast.usage.cacheRead + smart.usage.cacheRead }
      : smart.usage ?? fast.usage;
    return { ...smart, usage };
  }
}

/** The facts as plain sections for the model. */
export function describeReviewInput(r: ReviewInput): string {
  const out: string[] = [`Today is ${new Date(`${r.today}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })} ${r.today}. This check covers the last ${r.windowDays} days and today so far.`];
  if (r.name) out.push(`Their name: ${r.name}.`);
  if (r.activeMode) out.push(`Life mode on during these days: ${r.activeMode}.`);
  if (r.profile) out.push("", r.profile);
  if (r.northStar) out.push("", `North star this season: ${r.northStar}`);
  if (r.day) out.push(`Their planned day: ${Object.entries(r.day).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  if (r.nonNegotiables.length) {
    out.push("", "Non-negotiables (times seen in tasks/chat/journal this window):",
      ...r.nonNegotiables.map((n) => `- ${n.title} (${n.when}${n.pillar ? `, ${n.pillar}` : ""}): ${n.seen}`));
  }
  out.push("", "Goals (id | pillar | status | title):");
  for (const g of r.goals) {
    out.push(`- ${g.id} | ${g.pillar} | ${g.status} | ${g.title}${g.why ? ` | why: ${g.why}` : ""}${g.measure ? ` | measured by: ${g.measure}` : ""}${g.due_date ? ` | due ${g.due_date}` : ""}`);
    if (g.path) out.push(`  path: ${g.path}`);
    out.push(`  next steps linked: ${g.steps.length ? g.steps.map((s) => `${s.title}${s.due_date ? ` (due ${s.due_date})` : ""}`).join("; ") : "NONE"}`);
    if (g.pillarOpen.length) out.push(`  other open ${g.pillar} tasks: ${g.pillarOpen.map((s) => s.title).join("; ")}`);
  }
  out.push("", "Activity per pillar this window (tasks created, done, focus minutes, moments):");
  for (const [p, a] of Object.entries(r.activity)) {
    out.push(`- ${p}: created ${a.created}, done ${a.done}, focus ${a.focusMinutes} min${a.moments.length ? `, moments: ${a.moments.join(" / ")}` : ""}`);
  }
  if (r.habits.length) {
    out.push("", "Habits (they repeat; days ticked or let go this window):", ...r.habits.map((h) => {
      const goal = r.goals.find((g) => g.id === h.goal_id);
      return `- ${h.title} (${h.repeats} at ${h.time}${goal ? `, for goal "${goal.title}"` : h.pillar ? `, ${h.pillar}` : ""}, tracked since ${h.since}): ` +
        `done ${h.done.length ? h.done.join(", ") : "none ticked"}${h.skipped.length ? `; let go ${h.skipped.join(", ")}` : ""}`;
    }));
  }
  if (r.lists.length) {
    out.push("", "On the go or finished this window (books, series and so on):",
      ...r.lists.map((l) => `- ${l.list}: ${l.title}, ${l.status}${l.progress ? `, ${l.progress}` : ""} (last updated ${l.touched})`));
  }
  if (r.health) out.push("", r.health);
  if (r.schedule.length) out.push("", "Schedule (this window and next 7 days):", ...r.schedule.map((s) => `- ${s.when} · ${s.type} · ${s.title}${s.pillar ? ` (${s.pillar})` : ""}`));
  if (r.overdue.length) out.push("", "Overdue:", ...r.overdue.map((o) => `- ${o.title} (due ${o.due_date}${o.pillar ? `, ${o.pillar}` : ""})`));
  if (r.threads.length) out.push("", "On their mind (journal threads):", ...r.threads.map((t) => `- ${t.title} (${t.kind}, ${t.status}, ${t.days} days)`));
  if (r.journal.length) out.push("", "Journal:", ...r.journal.map((j) => `- ${j.day}${j.mood != null ? ` (mood ${j.mood})` : ""}: ${j.summary}`));
  if (r.said.length) out.push("", "What they told you in chat:", ...r.said.map((s) => `- ${s}`));
  if (r.lastReview) out.push("", `Last goal check (${r.lastReview.run_on}): ${r.lastReview.headline}`);
  out.push("", "Gaps found by code (cover each):", ...(r.flags.length ? r.flags.map((f) => `- ${f}`) : ["- none"]));
  return out.join("\n");
}
