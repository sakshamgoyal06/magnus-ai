import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { toolChoice, toolNudge } from "./toolChoice.js";

/**
 * "Gym at 8, photos on Sunday": one small Haiku call turns what they said about a day's plan into changes.
 * It only reads the words. Code makes the changes, lays the day out again and says whether it fits.
 */
export interface PlanSayInput {
  text: string;
  /** "Monday 4 January 2027 (2027-01-04)". */
  day: string;
  today: string;
  /** What's on the day, by short number. */
  things: { ref: number; title: string; at: string | null; minutes: number }[];
  /** Calendar events and work: they can't be moved here. */
  fixed: { title: string; from: string; to: string }[];
}
export type PlanSaid =
  | { op: "move"; ref: number; at: string }
  | { op: "length"; ref: number; minutes: number }
  | { op: "day"; ref: number; to: string | null }
  | { op: "new"; title: string; at: string | null; minutes: number | null }
  | { op: "reorder" } | { op: "lock" };
export interface PlanSayer {
  read(i: PlanSayInput): Promise<{ out: { changes: PlanSaid[]; note: string | null } | null; model: string; usage: { input: number; output: number; cacheRead?: number } }>;
}

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });
const TOOL = {
  name: "change_plan",
  description: "Give every change they asked for. Call exactly once.",
  strict: true,
  input_schema: {
    type: "object", additionalProperties: false, required: ["changes", "note"],
    properties: {
      changes: {
        type: "array",
        items: {
          type: "object", additionalProperties: false, required: ["op", "ref", "title", "at", "minutes", "to"],
          properties: {
            op: { type: "string", enum: ["move", "length", "day", "new", "reorder", "lock"], description: "move: a new start time that day. length: how long it takes. day: to another day, or off this one. new: something not in the list. reorder: put everything in the best order again. lock: they say the plan is good." },
            ref: nullable({ type: "integer", description: "The number of the thing. Null for new, reorder and lock." }),
            title: nullable({ type: "string", description: "Only for new: what it is, in their own words and language." }),
            at: nullable({ type: "string", description: "24-hour start time HH:MM, for move and new. Null for new when they gave none." }),
            minutes: nullable({ type: "integer", description: "For length, or for new when they said how long." }),
            to: nullable({ type: "string", description: "Only for day: YYYY-MM-DD. Null when they only want it off this day." }),
          },
        },
      },
      note: nullable({ type: "string", description: "Only when something they asked can't be done or isn't clear: one short plain sentence. Else null." }),
    },
  },
} as const;

export const PLAN_SAY_SYSTEM = `You read what someone says about the plan for one day in their LifeOS app and turn it into changes. They mix English and Hindi, and may be speaking, so expect small mishearings.
Rules:
- Only what they asked for. Never move, shorten or drop something they didn't mention.
- Times are 24-hour. Pick the sensible half of the day: gym at 8 is 08:00, dinner at 8 is 20:00. "After lunch" or "after gym" is the end of that thing, rounded up to 5 minutes; "before X" ends ten minutes before X starts.
- "Not tomorrow", "skip it", "leave it out" is day with to null. "On Sunday" is the next Sunday after the day being planned.
- Something they want done that isn't in the list is new, in their own words. Match loosely first: "the bank thing" is the listed bank task.
- Calendar events and work can't be changed here: say so in note.
- If nothing can be understood, give no changes and say what you need in note.`;

const Clock = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/).transform((t) => t.padStart(5, "0"));
const Out = z.object({
  changes: z.array(z.object({ op: z.string(), ref: z.number().int().nullish(), title: z.string().nullish(), at: z.string().nullish(), minutes: z.number().nullish(), to: z.string().nullish() })),
  note: z.string().nullish(),
});

const realDay = (d: string) => { const t = Date.parse(`${d}T00:00:00Z`); return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t) && new Date(t).toISOString().startsWith(d); };

/** Keep the changes that make sense; a bad one is dropped, not guessed at. */
export function readSaid(raw: unknown, refs: number[]): { changes: PlanSaid[]; note: string | null } | null {
  const p = Out.safeParse(raw);
  if (!p.success) return null;
  const changes: PlanSaid[] = [];
  for (const c of p.data.changes.slice(0, 30)) {
    const at = Clock.safeParse(c.at ?? "");
    const minutes = c.minutes != null && c.minutes >= 5 && c.minutes <= 720 ? Math.round(c.minutes) : null;
    const known = c.ref != null && refs.includes(c.ref) ? c.ref : null;
    if (c.op === "reorder" || c.op === "lock") changes.push({ op: c.op });
    else if (c.op === "new" && c.title?.trim()) changes.push({ op: "new", title: c.title.trim().slice(0, 200), at: at.success ? at.data : null, minutes });
    else if (known == null) continue;
    else if (c.op === "move" && at.success) changes.push({ op: "move", ref: known, at: at.data });
    else if (c.op === "length" && minutes) changes.push({ op: "length", ref: known, minutes });
    else if (c.op === "day" && (c.to == null || realDay(c.to))) changes.push({ op: "day", ref: known, to: c.to ?? null });
  }
  return { changes, note: p.data.note?.trim().slice(0, 300) || null };
}

export class ClaudePlanSayer implements PlanSayer {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string }) { this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {}); }

  async read(i: PlanSayInput) {
    const text = [
      `Today is ${i.today}. The day being planned: ${i.day}.`,
      "On it (number | start | minutes | what):",
      ...i.things.map((t) => `${t.ref} | ${t.at ?? "no room yet"} | ${t.minutes} | ${t.title}`),
      ...(i.fixed.length ? ["Calendar and work (can't be changed here):", ...i.fixed.map((f) => `- ${f.from}-${f.to} ${f.title}`)] : []),
      `They said: "${i.text}"`,
    ].join("\n");
    const res = await this.client.beta.messages.create({
      model: this.opts.model, max_tokens: 1500, output_config: { effort: "low" },
      system: [{ type: "text", text: PLAN_SAY_SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: [TOOL], tool_choice: toolChoice(this.opts.model, TOOL.name),
      messages: [{ role: "user", content: text + toolNudge(this.opts.model, TOOL.name) }],
    }, { timeout: 15_000, maxRetries: 1 });
    const usage = { input: res.usage.input_tokens, output: res.usage.output_tokens, cacheRead: res.usage.cache_read_input_tokens ?? 0 };
    const block = res.stop_reason === "refusal" ? undefined : res.content.find((b) => b.type === "tool_use");
    return { out: block?.type === "tool_use" ? readSaid(block.input, i.things.map((t) => t.ref)) : null, model: res.model, usage };
  }
}
