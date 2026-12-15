import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { SummaryInput, TagInput, TagOutput, WhatNowWriter, WhyInput } from "../domain/pickNow.js";
import { NEEDS } from "../domain/types.js";

/**
 * What now's three small Claude calls. The pick itself is code; these only put it in words.
 * - why: Haiku, one sentence (and a first step for a vague item), about 1.5k tokens in.
 * - tag: Haiku, size / effort / needs / first step for open tasks that have none, in batches.
 * - summarize: Sonnet, once a week, what the taps say in plain words.
 * Each is a strict tool the model is told to call; tool_choice stays auto (forcing a tool is a 400 on
 * the current Sonnet).
 */

const str = { type: "string" };
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

const WHY_TOOL = {
  name: "why_now",
  description: "Give the reason for this pick. Call exactly once.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["why", "first_step"],
    properties: {
      why: { ...str, description: "One sentence, under 25 words, that says why this is the thing to do right now, from the facts given." },
      first_step: nullable({ ...str, description: "Only for a vague task with no first step yet: the first concrete action, 10 minutes or less, starting with a verb. Else null." }),
    },
  },
} as const;

const TAG_TOOL = {
  name: "tag_tasks",
  description: "Tag every task in the list. Call exactly once with one entry per task.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["tasks"],
    properties: {
      tasks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "minutes", "energy", "needs", "vague", "first_step"],
          properties: {
            id: str,
            minutes: { type: "integer", description: "Realistic minutes to do it (or its first sitting if it's big)." },
            energy: { type: "string", enum: ["low", "medium", "high"] },
            needs: { type: "array", items: { type: "string", enum: [...NEEDS] }, description: "phone = doable on the phone; laptop; out = must go somewhere; person = needs someone else; quiet = needs a calm focused block. Empty if none." },
            vague: { type: "boolean", description: "True when there is no clear finished state." },
            first_step: nullable({ ...str, description: "For vague or big tasks: the first concrete action, 10 minutes or less, starting with a verb, in the task's language. Else null." }),
          },
        },
      },
    },
  },
} as const;

const SUMMARY_TOOL = {
  name: "taste_summary",
  description: "Write what What now has learned. Call exactly once.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["lines"],
    properties: {
      lines: { type: "array", items: str, description: "3 to 6 short lines, second person, each a pattern the numbers clearly show." },
    },
  },
} as const;

const WHY_SYSTEM = `You write the one line under a "What now?" pick in the LifeOS app. The app already chose the thing from the person's tasks, plans and habits; your job is to say why it's the right thing now so they can just start, with no decision left to make.
Rules: one sentence, under 25 words, warm and direct, second person. Use only the facts and reasons given; never invent any. Lead with the strongest reason (a date, a goal, the time they have, where they are, how they usually work). No "you should", no exclamation marks. Keep Hindi words as they are.
For a vague task with no first step, also give first_step: one concrete action of 10 minutes or less that starts it.`;

const TAG_SYSTEM = `You tag a person's open tasks so their LifeOS app can later pick the right one for the moment without asking them. For each task: realistic minutes for one sitting, the energy it takes, what it needs (phone, laptop, out, person, quiet; empty if none), whether it is vague (no clear finished state, like "work on portfolio" or "sort out taxes"), and for vague or big tasks a first step of 10 minutes or less in the task's own language. Keep Hindi words as they are. Tag every task given, using its id.`;

const SUMMARY_SYSTEM = `You write "What LifeOS knows about me": a few plain lines on what the person's taps on What now show about how they like to work. You get counts. Rules: 3 to 6 lines, second person, short, specific ("You start Wealth tasks in the morning far more than at night"). Only claim what the numbers clearly show; say nothing about weak patterns. No advice, no judgement, no therapy language.`;

const WhyOut = z.object({ why: z.string().min(3).max(300), first_step: z.string().max(200).nullable() });
const TagOut = z.object({
  tasks: z.array(z.object({
    id: z.string(), minutes: z.number().int().min(1).max(600), energy: z.enum(["low", "medium", "high"]),
    needs: z.array(z.enum(NEEDS)), vague: z.boolean(), first_step: z.string().max(200).nullable(),
  })),
});
const SummaryOut = z.object({ lines: z.array(z.string().min(3).max(300)).min(1).max(8) });

export class ClaudeWhatNow implements WhatNowWriter {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string; effort: "low" | "medium" | "high" }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  private async call(system: string, tool: typeof WHY_TOOL | typeof TAG_TOOL | typeof SUMMARY_TOOL, text: string, maxTokens: number) {
    const haiku = this.opts.model.startsWith("claude-haiku");
    const response = await this.client.beta.messages.create({
      model: this.opts.model,
      max_tokens: maxTokens,
      ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      output_config: { effort: this.opts.effort },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      tools: [tool],
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: `${text}\n\nCall ${tool.name} now.` }],
    });
    const usage = { input: response.usage.input_tokens, output: response.usage.output_tokens, cacheRead: response.usage.cache_read_input_tokens ?? 0 };
    const block = response.stop_reason === "refusal" ? undefined : response.content.find((b) => b.type === "tool_use");
    return { input: block?.type === "tool_use" ? block.input : null, model: response.model, usage };
  }

  async why(i: WhyInput) {
    const text = [
      `Pick: ${i.title}${i.originalText && i.originalText !== i.title ? ` (their words: "${i.originalText}")` : ""}`,
      `Kind: ${i.kind === "joy" ? "something for fun from their Joy lists" : "a task"}, about ${i.minutes} min.`,
      i.firstStep ? `First step already set: ${i.firstStep}` : i.vague ? "This task is vague and has no first step yet." : "",
      i.goal ? `It serves their goal: ${i.goal}.` : "",
      `Reasons the app found: ${i.reasons.length ? i.reasons.join("; ") : "it's next on their list"}.`,
      `Right now: ${i.facts.join(", ")}.`,
      i.profile.length ? `What their taps show: ${i.profile.join(" ")}` : "",
    ].filter(Boolean).join("\n");
    const r = await this.call(WHY_SYSTEM, WHY_TOOL, text, 1500);
    const p = r.input ? WhyOut.safeParse(r.input) : null;
    return { out: p?.success ? { why: p.data.why, firstStep: p.data.first_step } : null, model: r.model, usage: r.usage };
  }

  async tag(items: TagInput[]) {
    const text = ["Tasks (id | type | title | their words | notes):", ...items.map((t) =>
      `${t.id} | ${t.type} | ${t.title} | ${t.text?.slice(0, 200) ?? "-"} | ${t.notes?.slice(0, 200) ?? "-"}`)].join("\n");
    const r = await this.call(TAG_SYSTEM, TAG_TOOL, text, 6000);
    const p = r.input ? TagOut.safeParse(r.input) : null;
    return { out: p?.success ? (p.data.tasks as TagOutput[]) : null, model: r.model, usage: r.usage };
  }

  async summarize(i: SummaryInput) {
    const text = [i.name ? `Their name: ${i.name}.` : "", "Counts:", ...i.facts.map((f) => `- ${f}`)].filter(Boolean).join("\n");
    const r = await this.call(SUMMARY_SYSTEM, SUMMARY_TOOL, text, 2000);
    const p = r.input ? SummaryOut.safeParse(r.input) : null;
    return { out: p?.success ? p.data.lines : null, model: r.model, usage: r.usage };
  }
}

/** Haiku for the frequent calls, the smart model only for the weekly summary. */
export class RoutedWhatNow implements WhatNowWriter {
  constructor(private tiers: { fast: WhatNowWriter; smart: WhatNowWriter }) {}
  why(i: WhyInput) { return this.tiers.fast.why(i); }
  tag(items: TagInput[]) { return this.tiers.fast.tag(items); }
  summarize(i: SummaryInput) { return this.tiers.smart.summarize(i); }
}
