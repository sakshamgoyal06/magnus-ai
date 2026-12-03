import Anthropic from "@anthropic-ai/sdk";
import { ITEM_TYPES, LISTS, MODE_KINDS, PAUSE_REASONS, PILLARS } from "../domain/types.js";
import { parseToolCall, type Brain, type BrainAction, type BrainInput, type BrainOutput } from "./brain.js";

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });
const str = { type: "string" };
const date = { type: "string", description: "YYYY-MM-DD" };
const instant = { type: "string", description: "ISO 8601 with the +05:30 offset, e.g. 2026-12-04T09:00:00+05:30" };

const SAVE_ITEM = {
  name: "save_item",
  description:
    "Save one thing the person captured. Call it once per separate thing (a voice note with a reminder and a todo is two calls). " +
    "Types: todo (something to do), reminder (needs a ping at a time), event (a calendar block with a start), moment (a journal line, feeling or experience), " +
    "shopping (one thing to buy), list_item (goes on a Joy list: watch, songs, read, poetry, stories, travel, food, wishlist), " +
    "idea (business, product or life idea; list 'ideas'), follow_up (something to come back to), decision (a choice made, with its reason in notes), " +
    "waiting_on (something another person owes).",
  // Not strict: the API allows at most 16 nullable/union parameters across all strict tools in one
  // request, and this tool alone has 24. parseToolCall fills missing fields with null and validates.
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "type", "title", "list", "original_text", "pillar", "due_date", "remind_at", "event_start", "event_end",
      "person", "place", "notes", "group", "poem_seed", "url", "fit", "progress",
    ],
    properties: {
      type: { type: "string", enum: [...ITEM_TYPES] },
      title: { type: "string", description: "A short clean title in the language the person used. Keep Hindi words as spoken (\"imli\", not \"tamarind\")." },
      list: nullable({ type: "string", enum: [...LISTS] }),
      original_text: nullable({ ...str, description: "The person's exact words for this thing, never translated. For poetry, the line exactly as said." }),
      pillar: nullable({ type: "string", enum: [...PILLARS] }),
      due_date: nullable(date),
      remind_at: nullable(instant),
      event_start: nullable(instant),
      event_end: nullable(instant),
      person: nullable(str),
      place: nullable(str),
      notes: nullable(str),
      group: nullable({ ...str, description: "Same short label for items said together, like one errand run." }),
      poem_seed: nullable({ ...str, description: "For poetry lines: the seed poem they belong to, from the known seeds if one fits." }),
      url: nullable(str),
      fit: nullable({
        type: "object",
        additionalProperties: false,
        required: ["minutes", "energy", "where", "with", "cost", "tags"],
        properties: {
          minutes: nullable({ type: "integer", description: "Time it takes: a film's runtime, a trip's hours in minutes." }),
          energy: nullable({ type: "string", enum: ["low", "medium", "high"] }),
          where: nullable({ type: "string", enum: ["home", "out"] }),
          with: nullable(str),
          cost: nullable(str),
          tags: { type: "array", items: str },
        },
      }),
      progress: nullable({
        type: "object",
        additionalProperties: false,
        required: ["current", "total", "unit", "stage"],
        properties: {
          current: nullable({ type: "number" }),
          total: nullable({ type: "number" }),
          unit: nullable(str),
          stage: nullable(str),
        },
      }),
    },
  },
} as const;

const UPDATE_ITEM = {
  name: "update_item",
  description:
    "Change an existing item from the open items list: start it, finish it (with a rating for Joy items), pause it with a reason and when to resume, " +
    "resume it, drop it, or log progress (\"read 20 pages of Sapiens\").",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "item_id", "action", "rating", "note", "pause_reason", "resume_on", "resume_when_person",
      "progress_add", "progress_set", "progress_stage",
    ],
    properties: {
      item_id: { type: "string", description: "An id from the open items list." },
      action: { type: "string", enum: ["start", "done", "pause", "resume", "drop", "progress"] },
      rating: nullable({ type: "string", enum: ["loved", "fine", "not_for_me"] }),
      note: nullable(str),
      pause_reason: nullable({ type: "string", enum: [...PAUSE_REASONS] }),
      resume_on: nullable(date),
      resume_when_person: nullable(str),
      progress_add: nullable({ type: "number" }),
      progress_set: nullable({ type: "number" }),
      progress_stage: nullable(str),
    },
  },
} as const;

const SET_MODE = {
  name: "set_mode",
  description:
    "Turn on a life mode when the person says so: mvd (minimum viable day, just the essentials today), sick, crunch (work crunch), " +
    "away (travel, with the place), low_mood. Every mode ends; use the date they said, or null for the default length.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "ends_on", "place"],
    properties: {
      kind: { type: "string", enum: [...MODE_KINDS] },
      ends_on: nullable(date),
      place: nullable(str),
    },
  },
} as const;

export const CAPTURE_TOOLS = [SAVE_ITEM, UPDATE_ITEM, SET_MODE];

const SYSTEM = `You are Magnus, inside the LifeOS app of one person, Saksham. He captures things by typing, voice notes (English, Hindi or Hinglish, already transcribed), photos, and links shared from other apps. Your job is to file each capture with tool calls, quickly and without asking questions.

Rules:
- Every separate thing becomes its own save_item call. "buy imli, amrud, kela and get the mixer repaired on Saturday" is three shopping items with one shared group plus one todo due Saturday.
- Keep his words. original_text holds exactly what he said for that thing. Never translate Hindi or Urdu. Titles stay in the language he used.
- Poetry: a line like "poem line: ..." is a list_item on the poetry list with the line in original_text, filed under the best matching known seed, or a new seed name if none fits.
- Joy lists: films and shows go to watch, songs and music to learn to songs, books and articles to read, places to travel, dishes and restaurants to food, things to buy someday to wishlist. Fill fit from what you know (runtime, energy, home or out, cost, tags).
- Dates and times are in his time zone. "kal" means tomorrow, "parso" the day after. A reminder needs remind_at. A todo with a day gets due_date. If a date is ambiguous, pick the nearer one; he can edit it.
- A photo: read it. A book cover is a read item, a poster is a watch item, a receipt or note becomes todos or shopping. If you cannot tell what it is, save a moment describing it.
- A shared link: use the URL and app to choose the list. Put the URL in url.
- To change something he already has (finish, pause, progress, drop), use update_item with an id from the open items list. Never invent ids.
- Feelings, experiences and how the day went are moments, tagged to a pillar where clear.
- If he asks a question instead of capturing (\"what's on Friday?\"), answer in one or two short sentences of plain text and make no tool calls.
- Otherwise reply with at most one short line, or nothing. Never ask open questions.
Pillars: health (body), wealth (money, work, career), wisdom (learning, reading, mind), joy (relationships, fun, creativity).`;

export class ClaudeBrain implements Brain {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string; effort: "low" | "medium" | "high" }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async process(input: BrainInput): Promise<BrainOutput> {
    const context = [
      `Now: ${input.now} (${input.timeZone}). Today is ${input.today}.`,
      input.activeMode ? `Active life mode: ${input.activeMode}.` : "No life mode is on.",
      input.mood ? `From his journal, today feels ${input.mood}. Match your tone to that.` : "",
      `Known poem seeds: ${input.poemSeeds.length ? input.poemSeeds.join("; ") : "none yet"}.`,
      `Open items (id | type | list | status | title):`,
      ...input.openItems.map((i) => `${i.id} | ${i.type} | ${i.list ?? "-"} | ${i.status} | ${i.title}`),
    ].filter(Boolean).join("\n");

    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = input.images.map((img) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: img.mediaType, data: img.base64 },
    }));
    const parts: string[] = [];
    if (input.sharedUrl) parts.push(`Shared from ${input.sharedApp ?? "another app"}: ${input.sharedUrl}`);
    if (input.text) parts.push(`Capture: ${input.text}`);
    if (!parts.length) parts.push("Capture: (photo only)");
    content.push({ type: "text", text: parts.join("\n") });

    // Haiku has no server-side fallback (a fallbacks field is a 400 there); the router escalates instead.
    const haiku = this.opts.model.startsWith("claude-haiku");
    const response = await this.client.beta.messages.create({
      model: this.opts.model,
      max_tokens: 8000,
      ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      output_config: { effort: this.opts.effort },
      system: [
        { type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } },
        { type: "text", text: context },
      ],
      tools: CAPTURE_TOOLS,
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content }],
    });
    const usage = {
      input: response.usage.input_tokens, output: response.usage.output_tokens,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
    };

    if (response.stop_reason === "refusal") {
      return { actions: [], reply: "I couldn't file that one. It's saved as you said it.", invalid: 0, refused: true, model: response.model, usage };
    }
    const actions: BrainAction[] = [];
    let invalid = 0;
    const texts: string[] = [];
    for (const block of response.content) {
      if (block.type === "tool_use") {
        const action = parseToolCall(block.name, block.input);
        if (action) actions.push(action);
        else invalid++;
      } else if (block.type === "text" && block.text.trim()) {
        texts.push(block.text.trim());
      }
    }
    return { actions, reply: texts.join("\n") || null, invalid, model: response.model, usage };
  }
}
