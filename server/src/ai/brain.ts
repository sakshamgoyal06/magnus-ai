import { z } from "zod";
import type { ChatContext } from "../domain/chatContext.js";
import { ITEM_TYPES, MODE_KINDS, PAUSE_REASONS, PILLARS } from "../domain/types.js";
import { PERSON_ROLES } from "../domain/people.js";
import { REPEAT_EVERY, WEEKDAYS } from "../domain/comebacks.js";
import { PARTS, PRIORITIES } from "../domain/rhythm.js";
import type { Pack } from "./reading.js";
import type { Doubt, Report } from "./report.js";

/**
 * What Magnus can do with one capture. Claude returns these as tool calls; they are validated
 * here again before anything is written, because nothing should be saved from an input that
 * doesn't match the schema.
 */
export const SaveItem = z.object({
  type: z.enum(ITEM_TYPES),
  title: z.string().min(1).max(300),
  /** A list's slug from the known lists, or null. */
  list: z.string().max(60).nullable(),
  original_text: z.string().nullable(),
  pillar: z.enum(PILLARS).nullable(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  remind_at: z.string().nullable(),
  event_start: z.string().nullable(),
  event_end: z.string().nullable(),
  person: z.string().nullable(),
  place: z.string().nullable(),
  notes: z.string().nullable(),
  group: z.string().nullable(),
  poem_seed: z.string().nullable(),
  url: z.string().nullable(),
  goal_id: z.string().nullable(),
  fit: z.object({
    minutes: z.number().int().positive().nullable(),
    energy: z.enum(["low", "medium", "high"]).nullable(),
    where: z.enum(["home", "out"]).nullable(),
    with: z.string().nullable(),
    cost: z.string().nullable(),
    tags: z.array(z.string()),
    needs: z.array(z.enum(["phone", "laptop", "out", "person", "quiet"])).nullable(),
    vague: z.boolean().nullable(),
    first_step: z.string().max(200).nullable(),
  }).nullable(),
  progress: z.object({
    current: z.number().nullable(),
    total: z.number().nullable(),
    unit: z.string().nullable(),
    stage: z.string().nullable(),
  }).nullable(),
  // ---- organize (optional; older callers and the fast path leave them out) ----
  /** A new list to make and file this on, when they named one that doesn't exist. */
  new_list: z.object({
    name: z.string().min(1).max(60),
    description: z.string().max(200).nullable().optional(),
    template: z.enum(["media", "place", "shopping", "checklist", "notes"]).nullable().optional(),
  }).nullable().optional(),
  /** 0..1: how sure this is the right kind and place. */
  confidence: z.number().min(0).max(1).nullable().optional(),
  /** Up to two other places it could go. */
  alternatives: z.array(z.object({ type: z.enum(ITEM_TYPES), list: z.string().max(60).nullable() })).max(2).nullable().optional(),
  /** True when they didn't say when and Magnus picked the date or time. */
  when_guessed: z.boolean().nullable().optional(),
  /** People this thing is with, for, about, owed by, seen or wanted by. */
  people: z.array(z.object({ name: z.string().min(1).max(80), role: z.enum(PERSON_ROLES) })).max(6).nullable().optional(),
  // ---- comebacks (optional) ----
  /** "every morning", "every Monday": the reminder repeats. */
  repeat: z.object({
    every: z.enum(REPEAT_EVERY),
    on: z.array(z.enum(WEEKDAYS)).max(7).nullable().optional(),
    day_of_month: z.number().int().min(1).max(31).nullable().optional(),
    time: z.string().regex(/^\d{1,2}:\d{2}$/).nullable().optional(),
  }).nullable().optional(),
  /** "next time I see Maa": the person to bring this up with. */
  bring_up: z.string().min(1).max(80).nullable().optional(),
  // ---- places (optional) ----
  /** An id from their saved places: "buy atta at DMart" points at the DMart they saved. */
  place_id: z.string().max(60).nullable().optional(),
  // ---- learning (optional) ----
  /** True for something to do once they're on a trip ("look for pottery in Jaipur"), not before it ("book the flights"). */
  on_trip: z.boolean().nullable().optional(),
});
export type SaveItem = z.infer<typeof SaveItem>;

/** "No, that's for the together list", "that was a book": move something already filed. */
export const MoveItem = z.object({
  item_id: z.string(),
  list: z.string().max(60).nullable(),
  type: z.enum(ITEM_TYPES).nullable(),
  new_list_name: z.string().max(60).nullable(),
});
export type MoveItem = z.infer<typeof MoveItem>;

/** "We watched Panchayat, she loved it", "she wants Past Lives too": who has seen or wants what. */
export const TagPeople = z.object({
  item_id: z.string(),
  people: z.array(z.object({ name: z.string().min(1).max(80), role: z.enum(PERSON_ROLES), remove: z.boolean().nullable().optional() })).min(1).max(6),
});
export type TagPeople = z.infer<typeof TagPeople>;

/** A person and what to call them: "my wife is Riya, I call her Ri", "Mom's birthday is 3 March". */
export const RememberPerson = z.object({
  name: z.string().min(1).max(80),
  aliases: z.array(z.string().max(60)).max(10).nullable(),
  relation: z.string().max(60).nullable(),
  birthday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  tastes: z.string().max(300).nullable(),
});
export type RememberPerson = z.infer<typeof RememberPerson>;

/**
 * A feeling or reflection said in chat that could go in the journal: the evening shutdown offers it. A whole
 * entry (the message is a write-up of their day) goes straight into the journal instead.
 */
export const JournalCandidate = z.object({ text: z.string().min(1).max(4000), whole_entry: z.boolean().nullish(), heavy: z.boolean().nullish() });
export type JournalCandidate = z.infer<typeof JournalCandidate>;

/**
 * "Where's the nearest Honda service center?", "dinner at Toit": look it up on the map. The server searches
 * after Magnus answers and shows up to 3 matches to pick from. for_item ties the pick to a thing: the title
 * of something saved in this same message, or an id from the open items or related things.
 */
export const FindPlace = z.object({
  query: z.string().min(1).max(200),
  near: z.string().max(120).nullable(),
  for_item: z.string().max(300).nullable(),
});
export type FindPlace = z.infer<typeof FindPlace>;

/** "This is where I parked", "remember this chai stall": save where the phone is right now under a name. */
export const PinPlace = z.object({
  name: z.string().min(1).max(120),
  note: z.string().max(300).nullable(),
  for_item: z.string().max(300).nullable(),
});
export type PinPlace = z.infer<typeof PinPlace>;

/** "When I go to Jaipur in February": a trip they're going on, with whatever they said about it. */
export const NoteTrip = z.object({
  place: z.string().min(1).max(80),
  starts_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  ends_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  month: z.string().regex(/^\d{4}-\d{2}$/).nullable(),
  with: z.array(z.string().min(1).max(80)).max(12).nullable(),
  note: z.string().max(600).nullable(),
});
export type NoteTrip = z.infer<typeof NoteTrip>;

/** Something they hinted at but didn't say: blue pottery for Dad suggests he likes them. Only ever a question. */
export const GuessLikes = z.object({ person: z.string().min(1).max(80), likes: z.string().min(1).max(80) });
export type GuessLikes = z.infer<typeof GuessLikes>;

export const UpdateItem = z.object({
  item_id: z.string(),
  action: z.enum(["start", "done", "pause", "resume", "drop", "progress", "reschedule"]),
  rating: z.enum(["loved", "fine", "not_for_me"]).nullable(),
  note: z.string().nullable(),
  pause_reason: z.enum(PAUSE_REASONS).nullable(),
  resume_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  resume_when_person: z.string().nullable(),
  progress_add: z.number().nullable(),
  progress_set: z.number().nullable(),
  progress_stage: z.string().nullable(),
  /** reschedule: the new due day. Missing on older calls. */
  due_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  /** reschedule of a reminder: the new time. */
  remind_at: z.string().datetime({ offset: true }).nullish(),
});
export type UpdateItem = z.infer<typeof UpdateItem>;

export const SetMode = z.object({
  /** off: the current mode is over ("I'm back", "feeling better"). */
  kind: z.enum([...MODE_KINDS, "off"]),
  starts_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  ends_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  place: z.string().nullable(),
});
export type SetMode = z.infer<typeof SetMode>;

export const SPEND_CATEGORY_NAMES = [
  "food", "groceries", "shopping", "travel", "fuel", "bills", "rent", "health", "entertainment",
  "education", "home", "personal", "gifts", "investments", "people", "transfers", "cash", "other",
] as const;

/** A spend the person tells Magnus about: "450 lunch with Rohan, client meeting". */
export const LogSpend = z.object({
  amount: z.number().positive().max(100_000_000),
  merchant: z.string().max(120).nullable(),
  reason: z.string().max(300).nullable(),
  notes: z.string().max(1000).nullable(),
  category: z.enum(SPEND_CATEGORY_NAMES).nullable(),
  spent_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  paid_via: z.enum(["upi", "card", "netbanking", "cash", "wallet"]).nullable(),
  my_share: z.number().nonnegative().nullable(),
  split_with: z.string().max(200).nullable(),
  essential: z.boolean().nullable(),
  direction: z.enum(["debit", "credit"]).nullable(),
  original_text: z.string().nullable(),
});
export type LogSpend = z.infer<typeof LogSpend>;

/** Fix or remove a spend from the recent spends list: "that was 540 not 450", "delete the Uber one". */
export const EditSpend = z.object({
  spend_id: z.string(),
  delete: z.boolean().nullable(),
  amount: z.number().positive().nullable(),
  reason: z.string().max(300).nullable(),
  notes: z.string().max(1000).nullable(),
  category: z.enum(SPEND_CATEGORY_NAMES).nullable(),
  my_share: z.number().nonnegative().nullable(),
  split_with: z.string().max(200).nullable(),
  essential: z.boolean().nullable(),
  spent_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});
export type EditSpend = z.infer<typeof EditSpend>;

/** "Gym every morning", "I work 1 to 9", "make reading 3 times a week", "stop the evening walk". */
export const SetRoutine = z.object({
  action: z.enum(["create", "update", "stop"]),
  /** update and stop: the id from their normal week, or its name. */
  routine: z.string().max(200).nullable(),
  title: z.string().min(1).max(200).nullable(),
  kind: z.enum(["routine", "block"]).nullable(),
  part: z.enum(PARTS).nullable(),
  at: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/).nullable(),
  days: z.array(z.enum(WEEKDAYS)).max(7).nullable(),
  times_per_week: z.number().int().min(1).max(7).nullable(),
  minutes: z.number().int().min(1).max(1080).nullable(),
  priority: z.enum(PRIORITIES).nullable(),
  remind: z.boolean().nullable(),
  pillar: z.enum(PILLARS).nullable(),
  goal_id: z.string().nullable(),
});
export type SetRoutine = z.infer<typeof SetRoutine>;

/** What they did for a locked goal: a line, a number, pages, or something finished. */
export const LogGoal = z.object({
  goal_id: z.string(),
  /** Their exact words worth keeping with it: the line of the poem, a remark about the run. */
  note: z.string().max(8000).nullable(),
  track: z.string().max(60).nullable(),
  amount: z.number().nullable(),
  /** The book the pages were of, by id. */
  item_id: z.string().nullable(),
  did_step: z.boolean().nullable(),
  finished: z.object({ title: z.string().max(300).nullable().default(null), text: z.string().max(20_000).nullable().default(null) }).nullable(),
  /** The day it was, when not today. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});
export type LogGoal = z.infer<typeof LogGoal>;

export type BrainAction =
  | { tool: "save_item"; input: SaveItem }
  | { tool: "update_item"; input: UpdateItem }
  | { tool: "set_mode"; input: SetMode }
  | { tool: "set_routine"; input: SetRoutine }
  | { tool: "log_spend"; input: LogSpend }
  | { tool: "edit_spend"; input: EditSpend }
  | { tool: "move_item"; input: MoveItem }
  | { tool: "tag_people"; input: TagPeople }
  | { tool: "remember_person"; input: RememberPerson }
  | { tool: "journal_candidate"; input: JournalCandidate }
  | { tool: "find_place"; input: FindPlace }
  | { tool: "pin_place"; input: PinPlace }
  | { tool: "note_trip"; input: NoteTrip }
  | { tool: "guess_likes"; input: GuessLikes }
  | { tool: "log_goal"; input: LogGoal };

export interface BrainInput {
  text: string | null;
  images: { mediaType: "image/jpeg" | "image/png" | "image/webp"; base64: string }[];
  sharedUrl: string | null;
  sharedApp: string | null;
  /** What the shared link is (title, caption, account), read by the server. Null when there's no link or it couldn't be read. */
  sharedPreview?: string | null;
  /** The list they picked on the share sheet ("Food"): the shared thing goes there. */
  chosenList?: { slug: string; name: string } | null;
  now: string;
  today: string;
  timeZone: string;
  activeMode: string | null;
  openItems: { id: string; title: string; type: string; list: string | null; status: string }[];
  poemSeeds: string[];
  /** How today feels from the journal ("low", "good"...), so replies match the day. */
  mood?: string | null;
  /** How it came in. Voice text comes from the phone's speech recognition and may have misheard words. */
  via?: "text" | "voice" | "photo" | "share";
  /** This month's money in a few lines plus recent spends with ids, when there are any. */
  money?: string | null;
  /** Recent chat turns, journal, what's on his mind, what's coming up, goals: so Magnus can talk, not just file. */
  context?: ChatContext | null;
  /**
   * Organize: the person's lists, people, recent fixes and stored things that match these words.
   * Present only when the app knows custom lists and the new kinds (older apps get starter lists only).
   */
  organize?: OrganizeContext | null;
  /**
   * Ask: when the message reads as a question, what else matches its words across people, journal,
   * money and earlier chat (and things, for older apps without the organize context). One line each.
   */
  recall?: string[] | null;
  /** Live reply text for the app's streaming chat. Leave out for a plain request. */
  stream?: BrainStream | null;
  /**
   * Coaching through a task dump: "start" when this message is the dump (ask everything first, save
   * nothing), "continue" while they're answering (ask what's left, then give the plan and save it).
   * "bed" for the brain dump while closing the day: save it all, ask nothing.
   */
  coach?: "start" | "continue" | "quick" | "bed" | null;
  /** Their normal week: routines, taken time, room left per day, and today when it matters. */
  rhythm?: string | null;
  /** Coaching start: open with "take a breath" (their first couple of dumps, or a very long one). */
  calm?: boolean | null;
  /** How much is already open, and whether to point it out once today (they're over the limit). */
  load?: { open: number; today: number; slipped: number; nudge: boolean } | null;
  /** While coaching: what's already on their plate today (open items due or slipped, today's events), one line each. */
  plate?: string[] | null;
  /**
   * Places, for apps that show place cards: their saved places (one line each), whether a map search can
   * run, and whether the phone sent where it is now (needed to pin a spot).
   */
  places?: { lines: string[]; canSearch: boolean; here: boolean } | null;
  /** For apps that show the "tell me more" card: the trips Magnus knows about, one line each. */
  learn?: { trips: string[] } | null;
  /** The app can show what a message logged for a goal, and they have a locked goal. */
  goals?: boolean;
  /**
   * The index: every stored thing by title, and the last messages in short (search.ts). Keyword search can't find
   * "that Italian place" under "Toscano", or Hinglish under English; Magnus reading the whole list can.
   */
  index?: { things: { id: string; type: string; list: string | null; status: string; title: string }[]; chat: string[] } | null;
  /** Journal entries and earlier messages close in meaning to this one (meaning.ts), one line each. */
  near?: string[] | null;
  /** Set when this is a trimmed reading (reading.ts): what it includes beyond the core. Left out: everything. */
  packs?: ReadonlySet<Pack>;
}

export interface OrganizeContext {
  /** Every list they have: slug, name, what belongs there. */
  lists: { slug: string; name: string; description: string | null }[];
  /** May Magnus make a new list when they name one? (false for older apps) */
  canCreateLists: boolean;
  people: { name: string; aliases: string[]; relation: string | null; tastes: string | null }[];
  /** Recent fixes, one line each, newest first. */
  lessons: string[];
  /** Stored things that share words with this message, any status: for answering "where/what was..." and for not saving twice. */
  related: { id: string; type: string; list: string | null; status: string; title: string; text: string | null; people: string[] }[];
}

/**
 * Words as Magnus writes them. onText gets each new piece of reply text; onReset says "throw away what
 * you showed so far" (the cheap model's answer is being replaced by the smarter one). The final reply
 * in BrainOutput is always the one that counts. signal stops the model when the person taps stop.
 */
export interface BrainStream {
  onText(delta: string): void;
  onReset(): void;
  signal?: AbortSignal;
}

export interface BrainOutput {
  actions: BrainAction[];
  reply: string | null;
  invalid: number;
  /** Which tier answered: "code" (no model call) or the model id. Kept with the capture for cost tracking. */
  model?: string;
  /** The model declined; the router tries the next tier. */
  refused?: boolean;
  usage?: { input: number; output: number; cacheRead: number; cacheWrite?: number };
  /** Why tool calls failed validation: tool, field and kind of problem, never the person's words. */
  problems?: string[];
  /** What he says he did, for the app to check (report.ts). */
  report?: Report;
  /** The first answer didn't pass the check: why, whether a second one was asked for, and what is still wrong. */
  check?: { why: Doubt; retried: boolean; left: Doubt | null };
}

/** The seam the capture pipeline depends on: Claude in production, a fake in tests. */
export interface Brain {
  process(input: BrainInput): Promise<BrainOutput>;
}

export function parseToolCall(name: string, input: unknown): BrainAction | null {
  const r = checkToolCall(name, input);
  return r.ok ? r.action : null;
}

/** The same check, saying what was wrong: "save_item fit.minutes too_small". Field names only, no values. */
export function checkToolCall(name: string, input: unknown): { ok: true; action: BrainAction } | { ok: false; problems: string[] } {
  const schemas: Record<string, z.ZodTypeAny> = {
    save_item: SaveItem, update_item: UpdateItem, set_mode: SetMode, log_spend: LogSpend, edit_spend: EditSpend,
    move_item: MoveItem, tag_people: TagPeople, remember_person: RememberPerson, journal_candidate: JournalCandidate,
    find_place: FindPlace, pin_place: PinPlace, set_routine: SetRoutine, note_trip: NoteTrip, guess_likes: GuessLikes, log_goal: LogGoal,
  };
  const schema = schemas[name];
  if (!schema) return { ok: false, problems: ["unknown tool"] };
  const filled =
    name === "save_item" ? fillNulls(input, SAVE_ITEM_NESTED)
      : name === "log_spend" || name === "edit_spend" || name === "move_item" || name === "remember_person" || name === "find_place" || name === "pin_place" || name === "set_routine" || name === "note_trip" || name === "log_goal" ? fillShape(input, (schema as z.ZodObject<z.ZodRawShape>).shape) : input;
  let parsed = schema.safeParse(filled);
  if (!parsed.success) parsed = schema.safeParse(mended(filled, parsed.error.issues, name));
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => `${name} ${i.path.join(".") || "input"} ${i.code}`) };
  return { ok: true, action: { tool: name, input: parsed.data } as BrainAction };
}

/** Extras that only help a card look right. A broken one is left out rather than losing the thing it came with. */
const EXTRAS = new Set(["alternatives", "confidence", "when_guessed", "on_trip", "place_id", "fit"]);

/**
 * Haiku often writes a list or a yes/no as text: alternatives: "[{...}]", when_guessed: "true". In the replay of
 * 2 January 2027 that alone threw away most of its saves, and each one was then done again by Sonnet at 50 times
 * the price. The value is right and only its wrapping is wrong, so unwrap it; then drop an extra that still doesn't fit.
 */
function mended(input: unknown, issues: z.core.$ZodIssue[], name: string): unknown {
  const out = structuredClone(input) as Record<string, unknown>;
  for (const { path } of issues) {
    const key = path.at(-1);
    let at: unknown = out;
    for (const k of path.slice(0, -1)) at = (at as Record<PropertyKey, unknown> | undefined)?.[k];
    if (key === undefined || !at || typeof at !== "object") continue;
    const holder = at as Record<PropertyKey, unknown>;
    if (typeof holder[key] !== "string") continue;
    try { holder[key] = JSON.parse(holder[key]); } catch { /* not wrapped, just wrong */ }
  }
  if (name !== "save_item") return out;
  // One wrong detail of fit (energy: "medium-high") goes alone; the minutes and the rest stay.
  const fit = SaveItem.shape.fit.safeParse(out.fit);
  if (!fit.success && out.fit && typeof out.fit === "object" && !Array.isArray(out.fit)) {
    for (const { path } of fit.error.issues) if (path.length) (out.fit as Record<PropertyKey, unknown>)[path[0]!] = path[0] === "tags" ? [] : null;
    if (Object.values(out.fit).every((v) => v == null || (Array.isArray(v) && !v.length))) out.fit = null;
  }
  for (const key of EXTRAS) {
    if (out[key] == null) continue;
    if (!SaveItem.shape[key as keyof typeof SaveItem.shape].safeParse(out[key]).success) {
      out[key] = key === "alternatives" && Array.isArray(out[key])
        ? out[key].filter((a) => SaveItem.shape.alternatives.safeParse([a]).success).slice(0, 2) : null;
    }
  }
  return out;
}

/** Missing optional fields on the spend tools count as null. */
function fillShape(input: unknown, shape: Record<string, unknown>): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const out: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const key of Object.keys(shape)) if (out[key] === undefined) out[key] = null;
  return out;
}

const OPTIONAL_KEYS = new Set(["new_list", "confidence", "alternatives", "people", "repeat", "bring_up", "place_id", "on_trip"]);
const SAVE_ITEM_NESTED = { fit: ["minutes", "energy", "where", "with", "cost", "needs", "vague", "first_step"], progress: ["current", "total", "unit", "stage"] };

/**
 * save_item is not a strict tool (too many nullable fields for the API's strict-mode limit), so the
 * model may leave out fields it has nothing for. Treat a missing optional field as null.
 */
function fillNulls(input: unknown, nested: Record<string, string[]>): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const out: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const key of Object.keys(SaveItem.shape)) if (out[key] === undefined && !OPTIONAL_KEYS.has(key)) out[key] = null;
  for (const [key, fields] of Object.entries(nested)) {
    const v = out[key];
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const inner: Record<string, unknown> = { ...(v as Record<string, unknown>) };
      for (const f of fields) if (inner[f] === undefined) inner[f] = null;
      if (key === "fit" && inner.tags === undefined) inner.tags = [];
      out[key] = inner;
    }
  }
  return out;
}
