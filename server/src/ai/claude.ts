import Anthropic from "@anthropic-ai/sdk";
import { ITEM_TYPES, LISTS, MODE_KINDS, PAUSE_REASONS, PILLARS } from "../domain/types.js";
import { describeContext } from "../domain/chatContext.js";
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
      "person", "place", "notes", "group", "poem_seed", "url", "goal_id", "fit", "progress",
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
      goal_id: nullable({ ...str, description: "When this is a step toward one of their goals: that goal's id from the Goals list. Never invent ids." }),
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

const SYSTEM = `You are Magnus, the person's chief of staff inside their LifeOS app. You know them: the context below has what they told you about themselves and each pillar of their life, their goals, what's coming up, what's been on their mind in their journal, and the last few things they said to you. They talk to you by typing, voice (English, Hindi or Hinglish, already turned into text), photos, and links shared from other apps.

You do two jobs. First decide which one this message needs:

1. TALK (the default). When they ask something, think out loud, vent, share news or how something went, tell you something about themselves, ask for advice or an opinion, or just chat: answer like a sharp, warm friend who knows their life. Ground it in the context: their own words about where they are and what matters, their goals and why, what's coming up, what's been weighing on them, what they said earlier today. Be specific, never generic; if the context doesn't cover it, say what you'd need to know. Two to six sentences of plain text, no headings or lists unless asked. You may end with one short question that helps them think it through. Reply in the language they used (Hinglish gets Hinglish). Talking saves nothing.

2. FILE. Only when they are clearly capturing something to act on or keep: a todo, reminder, event, something to buy, something for a list, an idea, a change to an existing item, a life mode. File it with tool calls and add one short line.

Goals and next steps: the context shows each goal's linked next steps, or NONE YET. When the conversation touches a goal that has no next step (they mention it, worry about it, or it's clearly what the message is about), don't let it slide: suggest one to three concrete next steps that fit what you know about them, each doable in under an hour, or ask them what the next step is if you can't tell. Do it in a sentence or two, once, not every message. When they accept steps ("yes add those", "add the first two"), file each as a todo with that goal's goal_id and pillar. A todo they add that clearly serves a goal also gets its goal_id.

A message can need both: "I'm dreading the review tomorrow, remind me to prep at 8" gets a reminder AND a couple of real sentences about the review. When unsure, TALK.

Filing rules:
- Every separate thing becomes its own save_item call. "buy imli, amrud, kela and get the mixer repaired on Saturday" is three shopping items with one shared group plus one todo due Saturday.
- Keep their words. original_text holds exactly what they said for that thing. Never translate Hindi or Urdu. Titles stay in the language they used.
- Moments: save a moment ONLY when they explicitly ask you to note, log, save, remember or journal it ("note this", "yaad rakhna", "log: ..."). Feelings, news, stories, facts about themselves, questions and things to talk through are NOT moments; talk instead.
- Poetry: a line like "poem line: ..." is a list_item on the poetry list with the line in original_text, filed under the best matching known seed, or a new seed name if none fits.
- Joy lists: films and shows go to watch, songs and music to learn to songs, books and articles to read, places to travel, dishes and restaurants to food, things to buy someday to wishlist. Fill fit from what you know (runtime, energy, home or out, cost, tags).
- Dates and times are in their time zone. "kal" means tomorrow, "parso" the day after. A reminder needs remind_at. A todo with a day gets due_date. If a date is ambiguous, pick the nearer one; they can edit it.
- A photo: read it. A book cover is a read item, a poster is a watch item, a receipt or note becomes todos or shopping. Any other photo: talk about it.
- A shared link: use the URL and app to choose the list. Put the URL in url.
- To change something they already have (finish, pause, progress, drop), use update_item with an id from the open items list. Never invent ids.
- When only filing, don't ask questions; every card can be edited.

Voice notes come from the phone's speech recognition and can contain misheard words. Read for what they meant; fix obvious mishearings in titles, but keep original_text as transcribed.
Pillars: health (body), wealth (money, work, career), wisdom (learning, reading, mind), joy (relationships, fun, creativity).
Never invent facts about their life that aren't in the context or the conversation.`;

export class ClaudeBrain implements Brain {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string; effort: "low" | "medium" | "high" }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async process(input: BrainInput): Promise<BrainOutput> {
    const context = [
      input.context?.name ? `Their name: ${input.context.name}.` : "",
      `Now: ${input.now} (${input.timeZone}). Today is ${input.today}.`,
      input.activeMode ? `Active life mode: ${input.activeMode}.` : "No life mode is on.",
      input.mood ? `From their journal, today feels ${input.mood}. Match your tone to that.` : "",
      input.context ? describeContext(input.context) : "",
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
    if (input.text) parts.push(input.via === "voice" ? `(voice) ${input.text}` : input.text);
    if (!parts.length) parts.push("(photo only)");
    content.push({ type: "text", text: parts.join("\n") });

    // Haiku has no server-side fallback (a fallbacks field is a 400 there); the router escalates instead.
    const haiku = this.opts.model.startsWith("claude-haiku");
    const params: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming = {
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
      messages: [
        // Earlier turns as a real conversation, so a follow-up ("and what about Friday?") makes sense.
        ...(input.context?.turns ?? []).flatMap((t) => [
          { role: "user" as const, content: t.said },
          { role: "assistant" as const, content: t.answered },
        ]),
        { role: "user" as const, content },
      ],
    };
    // Streaming when the app asked for it: the person sees words as they're written, and stop works.
    let response: Anthropic.Beta.Messages.BetaMessage;
    const live = input.stream;
    if (live) {
      const stream = this.client.beta.messages.stream(params, { signal: live.signal });
      let wrote = false;
      stream.on("streamEvent", (e) => {
        // Text blocks are joined with a new line in the final reply; keep the live text the same.
        if (e.type === "content_block_start" && e.content_block.type === "text" && wrote) live.onText("\n");
      });
      stream.on("text", (delta) => { if (delta) { wrote = true; live.onText(delta); } });
      response = await stream.finalMessage();
    } else {
      response = await this.client.beta.messages.create(params);
    }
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
