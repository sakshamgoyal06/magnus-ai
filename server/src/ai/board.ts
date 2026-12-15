import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

/** What Magnus knows when suggesting chips for a new Board card. */
export interface SuggestInput {
  stage: "obstacles" | "plans";
  pillar: string;
  title: string;
  goal: { why: string | null; measure: string | null; due_date: string | null } | null;
  /** The obstacle picked in step one (for plans). */
  obstacle?: string | null;
  /** A few lines from their profile for this pillar: now / what matters. */
  context?: string[];
}

export interface SuggestOutput {
  chips: string[] | null;
  model: string | null;
  usage: { input: number; output: number } | null;
}

export interface BoardCoach {
  suggest(input: SuggestInput): Promise<SuggestOutput>;
}

/** Shown when Magnus is slow (over 4 s on the phone), offline, or fails. The flow never waits on him. */
export const BUILT_IN_OBSTACLES = ["Not enough time", "Plans keep slipping", "Money runs short"];
export const BUILT_IN_PLANS = ["do a 10-minute version", "set a new date tonight", "tell someone and ask for help"];

const SYSTEM = `You help someone pin a picture to their goal board in LifeOS. The research behind it (WOOP, mental contrasting with implementation intentions): a wish only helps when paired with the real obstacle and an if-then plan.

You give exactly 3 short tap options.
- stage "obstacles": 3 likely things that could get in the way of THIS goal, inside the person's control or life (time, money, energy, people, habits). Under 6 words each. No "lack of motivation" cliches.
- stage "plans": 3 concrete things they'll do IF the given obstacle happens. Each continues "If that happens, then I'll ..." so start with a verb in lower case, no "I will". Under 12 words, specific, doable in a day, tied to a time or place when you can.
Use what you're told about the goal and the person. Never invent names, numbers or facts. If they write in Hindi or Hinglish, answer the same way. No emoji, no affirmations.`;

const TOOL = {
  name: "chips",
  description: "The three tap options.",
  strict: true,
  input_schema: {
    type: "object" as const,
    additionalProperties: false,
    properties: { chips: { type: "array", items: { type: "string" } } },
    required: ["chips"],
  },
};

const Output = z.object({ chips: z.array(z.string().min(1).max(120)).min(1) });

export function describeSuggest(i: SuggestInput): string {
  const lines = [`stage: ${i.stage}`, `pillar: ${i.pillar}`, `goal: ${i.title}`];
  if (i.goal?.why) lines.push(`why it matters: ${i.goal.why}`);
  if (i.goal?.measure) lines.push(`measure: ${i.goal.measure}`);
  if (i.goal?.due_date) lines.push(`by: ${i.goal.due_date}`);
  if (!i.goal) lines.push("(a dream with no goal yet)");
  if (i.stage === "plans") lines.push(`obstacle: ${i.obstacle ?? "(not given)"}`);
  for (const c of i.context ?? []) lines.push(`about them: ${c}`);
  return lines.join("\n");
}

/** Tidy model chips: trimmed, no trailing full stop, no "I will" lead, three at most, no repeats. */
export function cleanChips(chips: string[], stage: SuggestInput["stage"]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let c of chips) {
    c = c.trim().replace(/\s+/g, " ").replace(/[.。]+$/, "");
    if (stage === "plans") c = c.replace(/^(then\s+)?(i'?ll|i will)\s+/i, "");
    if (stage === "plans" && c) c = c[0]!.toLowerCase() + c.slice(1);
    const k = c.toLowerCase();
    if (!c || seen.has(k)) continue;
    seen.add(k);
    out.push(c);
    if (out.length === 3) break;
  }
  return out;
}

export class ClaudeBoardCoach implements BoardCoach {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async suggest(input: SuggestInput): Promise<SuggestOutput> {
    const response = await this.client.beta.messages.create({
      model: this.opts.model,
      max_tokens: 400,
      output_config: { effort: "low" },
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: [TOOL],
      tool_choice: { type: "tool", name: "chips" },
      messages: [{ role: "user", content: describeSuggest(input) }],
    });
    const usage = { input: response.usage.input_tokens, output: response.usage.output_tokens };
    const call = response.content.find((b) => b.type === "tool_use");
    const parsed = call ? Output.safeParse(call.input) : null;
    const chips = parsed?.success ? cleanChips(parsed.data.chips, input.stage) : [];
    return { chips: chips.length ? chips : null, model: response.model, usage };
  }
}
