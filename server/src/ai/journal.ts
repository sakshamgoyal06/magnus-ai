import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

/**
 * Journal structuring. One cheap model call per entry: Haiku, escalating to Sonnet only when
 * Haiku declines, returns an invalid tool call, or the entry is very long. Matching threads is
 * done in SQL first (see domain/journal.ts), so the model only picks among a few candidates.
 */

export const MOODS = ["very_low", "low", "okay", "good", "great"] as const;
export const ENERGIES = ["drained", "low", "steady", "high", "buzzing"] as const;
export const THREAD_KINDS = ["problem", "worry", "hope"] as const;
export const LONG_ENTRY_CHARS = 3000;

/** -2..+2 from the label. */
export const scale = (labels: readonly string[], v: string) => labels.indexOf(v) - 2;

const ThreadRef = z.object({
  match_id: z.string().nullable(),
  title: z.string().min(1).max(200),
  kind: z.enum(THREAD_KINDS),
  feeling: z.enum(MOODS),
  quote: z.string().max(500).nullable(),
  looks_solved: z.boolean(),
});

export const Structured = z.object({
  mood: z.enum(MOODS),
  energy: z.enum(ENERGIES),
  feelings: z.array(z.string().max(60)).max(8),
  themes: z.array(z.string().max(60)).max(8),
  wins: z.array(z.string().max(300)).max(10),
  struggles: z.array(z.string().max(300)).max(10),
  gratitude: z.array(z.string().max(300)).max(10),
  people: z.array(z.string().max(80)).max(10),
  summary: z.string().max(400),
  reply: z.string().max(400),
  threads: z.array(ThreadRef).max(8),
});
export type Structured = z.infer<typeof Structured>;

export interface JournalInput {
  text: string;
  today: string;
  now: string;
  /** Open and recently solved threads that share words with this entry, picked in SQL. */
  candidates: { id: string; title: string; kind: string; status: string }[];
}

export interface JournalOutput {
  structured: Structured | null;
  refused?: boolean;
  invalid?: boolean;
  model?: string;
  usage?: { input: number; output: number; cacheRead: number };
}

export interface WeeklyInput {
  week: { day: string; mood: number | null; summaries: string[]; themes: string[] }[];
  themeMood: { theme: string; days: number; mood: number }[];
}

export interface Journaler {
  structure(input: JournalInput): Promise<JournalOutput>;
  /** At most two plain observations about the week, or null when there is nothing worth saying. */
  weeklyNote?(input: WeeklyInput): Promise<string | null>;
}

const str = { type: "string" };
const strs = { type: "array", items: str };

const STRUCTURE_ENTRY = {
  name: "structure_entry",
  description: "Structure one journal entry. Call exactly once.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["mood", "energy", "feelings", "themes", "wins", "struggles", "gratitude", "people", "summary", "reply", "threads"],
    properties: {
      mood: { type: "string", enum: [...MOODS] },
      energy: { type: "string", enum: [...ENERGIES] },
      feelings: { ...strs, description: "1-3 word feelings, e.g. tired, proud, anxious." },
      themes: { ...strs, description: "Short lowercase life areas, e.g. work, family, health, money, sleep, visa." },
      wins: { ...strs, description: "Good things that happened, in his words." },
      struggles: { ...strs, description: "Problems or what weighed on him, in his words." },
      gratitude: strs,
      people: strs,
      summary: { ...str, description: "One line, in the language he used." },
      reply: { ...str, description: "One short line back to him, at most 20 words." },
      threads: {
        type: "array",
        description: "Ongoing problems, worries or hopes in this entry worth tracking over weeks. Not one-off moments.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["match_id", "title", "kind", "feeling", "quote", "looks_solved"],
          properties: {
            match_id: { anyOf: [str, { type: "null" }], description: "An id from the candidate threads if it is the same thing, else null." },
            title: { ...str, description: "Short name in his words, e.g. \"visa\", \"sleep schedule\", \"Papa ki tabiyat\"." },
            kind: { type: "string", enum: [...THREAD_KINDS] },
            feeling: { type: "string", enum: [...MOODS], description: "How he feels about this thing right now." },
            quote: { anyOf: [str, { type: "null" }], description: "The few words he used about it, exactly." },
            looks_solved: { type: "boolean", description: "True only if he says it is sorted, over, or no longer a problem." },
          },
        },
      },
    },
  },
} as const;

const SYSTEM = `You are Magnus, a warm companion inside Saksham's LifeOS app. He journals by voice or typing in English, Hindi, Urdu or Hinglish. Structure each entry with one structure_entry call.

Rules:
- Keep his words. Wins, struggles, gratitude, quotes and the summary use the language and words he used. Never translate Hindi or Urdu.
- Read mood and energy from what he says and how he says it. If unclear, use okay and steady.
- Threads are things that last: a stuck visa, a hard manager, sleep, a relationship worry, a goal he hopes for. Link to a candidate id only when it is clearly the same thing. Mark looks_solved only when he says it is done or no longer a problem.
- reply: one short human line that matches his day. Celebrate with him on good days; on low days be gentle and present, no advice lists, no therapy language, no exclamation marks. Hinglish if he wrote Hinglish.`;

export class ClaudeJournaler implements Journaler {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string; effort: "low" | "medium" | "high" }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  private get extra() {
    // Haiku has no server-side fallback; the router escalates instead.
    return this.opts.model.startsWith("claude-haiku")
      ? {}
      : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };
  }

  async structure(input: JournalInput): Promise<JournalOutput> {
    const context = [
      `Now: ${input.now}. Today is ${input.today}.`,
      "Candidate threads (id | kind | status | title):",
      ...(input.candidates.length ? input.candidates.map((t) => `${t.id} | ${t.kind} | ${t.status} | ${t.title}`) : ["none"]),
    ].join("\n");
    const response = await this.client.beta.messages.create({
      model: this.opts.model,
      max_tokens: 4000,
      ...this.extra,
      output_config: { effort: this.opts.effort },
      system: [
        { type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } },
        { type: "text", text: context },
      ],
      tools: [STRUCTURE_ENTRY],
      tool_choice: { type: "tool", name: "structure_entry" },
      messages: [{ role: "user", content: `Journal entry:\n${input.text}` }],
    });
    const usage = {
      input: response.usage.input_tokens, output: response.usage.output_tokens,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
    };
    if (response.stop_reason === "refusal") return { structured: null, refused: true, model: response.model, usage };
    const call = response.content.find((b) => b.type === "tool_use");
    const parsed = call ? Structured.safeParse(call.input) : null;
    if (!parsed?.success) return { structured: null, invalid: true, model: response.model, usage };
    return { structured: parsed.data, model: response.model, usage };
  }

  async weeklyNote(input: WeeklyInput): Promise<string | null> {
    const response = await this.client.beta.messages.create({
      model: this.opts.model,
      max_tokens: 1500,
      ...this.extra,
      output_config: { effort: this.opts.effort },
      system:
        "You are Magnus, Saksham's companion. From a week of journal summaries and longer-term mood-by-theme numbers, " +
        "write at most two short plain observations he would find useful, e.g. what tends to come with his good or low days. " +
        "Be specific, kind and brief (under 60 words total). No advice lists, no therapy language. " +
        "Keep any Hindi or Urdu words as written. If nothing is worth saying, reply with exactly NONE.",
      messages: [{ role: "user", content: JSON.stringify(input) }],
    });
    const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
    return !text || text === "NONE" ? null : text;
  }
}

export class RoutedJournaler implements Journaler {
  constructor(private tiers: { fast: Journaler; smart: Journaler }) {}

  async structure(input: JournalInput): Promise<JournalOutput> {
    if (input.text.length > LONG_ENTRY_CHARS) return this.tiers.smart.structure(input);
    const fast = await this.tiers.fast.structure(input);
    if (fast.structured) return fast;
    const smart = await this.tiers.smart.structure(input);
    return { ...smart, usage: sum(fast.usage, smart.usage) };
  }

  weeklyNote(input: WeeklyInput) {
    return this.tiers.smart.weeklyNote?.(input) ?? Promise.resolve(null);
  }
}

function sum(a?: JournalOutput["usage"], b?: JournalOutput["usage"]) {
  if (!a) return b;
  if (!b) return a;
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead };
}
