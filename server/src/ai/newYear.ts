import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

/** What Magnus knows when breaking a year goal down. */
export interface BreakdownInput {
  pillar: string;
  title: string;
  why?: string | null;
  measure?: string | null;
  year: number;
  /** A few lines from their profile for this pillar. */
  context?: string[];
  /** What happened with the goal this one carries on or grows from, when there is one. */
  history?: string[];
}

export interface Breakdown {
  measure: string;
  milestones: string[];
  habit: { action: string; every: "day" | "weekday" | "week"; on: string[] | null };
  minimum: string;
  failSafe: { if: string; then: string };
  /** 2-3 short English photo searches for what reaching this goal looks like. */
  pictureQueries?: string[];
  /** For a goal carried on from last year: what worked and what didn't, from what actually happened. */
  lastTime?: { worked: string[]; didnt: string[] };
}

export interface BreakdownOutput { breakdown: Breakdown | null; model: string | null; usage: { input: number; output: number } | null }

export interface YearCoach { breakdown(input: BreakdownInput): Promise<BreakdownOutput> }

const SYSTEM = `You help someone set up one goal for the year in LifeOS so it actually holds. Research you lean on: specific measurable goals beat vague ones; lead measures (a steady action) beat watching the outcome; tiny minimum versions keep a streak alive on bad days ("never miss twice"); if-then plans (implementation intentions) protect against the known obstacle.

Break the goal down into:
- measure: how they'll know on 31 December, one short line with a number when it fits.
- milestones: exactly 4, one per quarter (Q1..Q4), each a checkpoint that builds to the measure. Under 9 words each.
- habit: the one steady action that moves it most. action under 7 words, starts with a verb. every is "day", "weekday" or "week"; for "week" give on as 1-4 of sun mon tue wed thu fri sat.
- minimum: the 2-minute version of that action that still counts on a bad day. Under 9 words, starts with a verb.
- failSafe: if = the most likely way this slips (under 8 words, no leading "if"); then = what they'll do (under 12 words, starts with a verb, no "I will").
- lastTime: only when you're given "last time" history (a goal they're carrying on or levelling up). worked = up to 3 things that went well, didnt = up to 3 things that didn't, each under 14 words, specific to the numbers and tasks you're given, kind but honest. Then make this year's habit, minimum and fail-safe fix what didn't work. With no history, give empty lists.
- pictureQueries: 3 short English stock-photo searches (2-4 words each) showing what having reached this goal looks like: the place, the scene, the feeling. Concrete nouns, no people's names, always in English even if the goal is not.
Build every part from the goal and its why exactly as written now; if a measure is given, aim the milestones at it. Use only what you're told. Never invent names or facts. If the goal is in Hindi or Hinglish, answer the same way. No emoji, no affirmations, no cliches.`;

const TOOL = {
  name: "breakdown",
  description: "The goal, broken down.",
  strict: true,
  input_schema: {
    type: "object" as const,
    additionalProperties: false,
    properties: {
      measure: { type: "string" },
      milestones: { type: "array", items: { type: "string" } },
      habit: {
        type: "object", additionalProperties: false,
        properties: { action: { type: "string" }, every: { type: "string", enum: ["day", "weekday", "week"] }, on: { type: "array", items: { type: "string", enum: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] } } },
        required: ["action", "every", "on"],
      },
      minimum: { type: "string" },
      failSafe: { type: "object", additionalProperties: false, properties: { if: { type: "string" }, then: { type: "string" } }, required: ["if", "then"] },
      pictureQueries: { type: "array", items: { type: "string" } },
      lastTime: {
        type: "object", additionalProperties: false,
        properties: { worked: { type: "array", items: { type: "string" } }, didnt: { type: "array", items: { type: "string" } } },
        required: ["worked", "didnt"],
      },
    },
    required: ["measure", "milestones", "habit", "minimum", "failSafe", "pictureQueries", "lastTime"],
  },
};

const short = z.string().trim().min(1).max(160);
const Output = z.object({
  measure: short,
  milestones: z.array(short).min(1),
  habit: z.object({ action: short, every: z.enum(["day", "weekday", "week"]), on: z.array(z.enum(["sun", "mon", "tue", "wed", "thu", "fri", "sat"])).nullish() }),
  minimum: short,
  failSafe: z.object({ if: short, then: short }),
  pictureQueries: z.array(z.string().trim().max(60)).nullish(),
  lastTime: z.object({ worked: z.array(z.string().max(200)), didnt: z.array(z.string().max(200)) }).nullish(),
});

export function describeBreakdown(i: BreakdownInput): string {
  const lines = [`year: ${i.year}`, `pillar: ${i.pillar}`, `goal: ${i.title}`];
  if (i.why) lines.push(`why it matters: ${i.why}`);
  if (i.measure) lines.push(`measure they gave: ${i.measure}`);
  for (const c of i.context ?? []) lines.push(`about them: ${c}`);
  for (const h of i.history ?? []) lines.push(`last time: ${h}`);
  return lines.join("\n");
}

const strip = (s: string) => s.trim().replace(/\s+/g, " ").replace(/[.。]+$/, "");

/** Tidy the model's answer: no trailing full stops, no "If"/"I will" leads, four milestones at most. */
export function cleanBreakdown(b: z.infer<typeof Output>): Breakdown {
  const on = b.habit.every === "week" ? [...new Set(b.habit.on ?? [])].slice(0, 4) : null;
  return {
    measure: strip(b.measure),
    milestones: b.milestones.map(strip).map((m) => m.replace(/^q[1-4]\s*[:\-–]\s*/i, "")).filter(Boolean).slice(0, 4),
    habit: { action: strip(b.habit.action), every: b.habit.every === "week" && !on?.length ? "day" : b.habit.every, on: on?.length ? on : null },
    minimum: strip(b.minimum),
    failSafe: { if: strip(b.failSafe.if).replace(/^if\s+/i, ""), then: strip(b.failSafe.then).replace(/^(then\s+)?(i'?ll|i will)\s+/i, "") },
    lastTime: b.lastTime && (b.lastTime.worked.length || b.lastTime.didnt.length)
      ? { worked: b.lastTime.worked.map(strip).filter(Boolean).slice(0, 3), didnt: b.lastTime.didnt.map(strip).filter(Boolean).slice(0, 3) }
      : undefined,
    pictureQueries: (b.pictureQueries ?? []).map(strip).filter((q, i, all) => q && all.findIndex((x) => x.toLowerCase() === q.toLowerCase()) === i).slice(0, 3),
  };
}

export class ClaudeYearCoach implements YearCoach {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async breakdown(input: BreakdownInput): Promise<BreakdownOutput> {
    const response = await this.client.beta.messages.create({
      model: this.opts.model,
      max_tokens: 600,
      output_config: { effort: "low" },
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: [TOOL],
      tool_choice: { type: "tool", name: "breakdown" },
      messages: [{ role: "user", content: describeBreakdown(input) }],
    });
    const usage = { input: response.usage.input_tokens, output: response.usage.output_tokens };
    const call = response.content.find((b) => b.type === "tool_use");
    const parsed = call ? Output.safeParse(call.input) : null;
    return { breakdown: parsed?.success ? cleanBreakdown(parsed.data) : null, model: response.model, usage };
  }
}
