import { z } from "zod";
import type { ChatContext } from "../domain/chatContext.js";
import { ITEM_TYPES, LISTS, MODE_KINDS, PAUSE_REASONS, PILLARS } from "../domain/types.js";

/**
 * What Magnus can do with one capture. Claude returns these as tool calls; they are validated
 * here again before anything is written, because nothing should be saved from an input that
 * doesn't match the schema.
 */
export const SaveItem = z.object({
  type: z.enum(ITEM_TYPES),
  title: z.string().min(1).max(300),
  list: z.enum(LISTS).nullable(),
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
  }).nullable(),
  progress: z.object({
    current: z.number().nullable(),
    total: z.number().nullable(),
    unit: z.string().nullable(),
    stage: z.string().nullable(),
  }).nullable(),
});
export type SaveItem = z.infer<typeof SaveItem>;

export const UpdateItem = z.object({
  item_id: z.string(),
  action: z.enum(["start", "done", "pause", "resume", "drop", "progress"]),
  rating: z.enum(["loved", "fine", "not_for_me"]).nullable(),
  note: z.string().nullable(),
  pause_reason: z.enum(PAUSE_REASONS).nullable(),
  resume_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  resume_when_person: z.string().nullable(),
  progress_add: z.number().nullable(),
  progress_set: z.number().nullable(),
  progress_stage: z.string().nullable(),
});
export type UpdateItem = z.infer<typeof UpdateItem>;

export const SetMode = z.object({
  kind: z.enum(MODE_KINDS),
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

export type BrainAction =
  | { tool: "save_item"; input: SaveItem }
  | { tool: "update_item"; input: UpdateItem }
  | { tool: "set_mode"; input: SetMode }
  | { tool: "log_spend"; input: LogSpend }
  | { tool: "edit_spend"; input: EditSpend };

export interface BrainInput {
  text: string | null;
  images: { mediaType: "image/jpeg" | "image/png" | "image/webp"; base64: string }[];
  sharedUrl: string | null;
  sharedApp: string | null;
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
  /** Live reply text for the app's streaming chat. Leave out for a plain request. */
  stream?: BrainStream | null;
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
  usage?: { input: number; output: number; cacheRead: number };
}

/** The seam the capture pipeline depends on: Claude in production, a fake in tests. */
export interface Brain {
  process(input: BrainInput): Promise<BrainOutput>;
}

export function parseToolCall(name: string, input: unknown): BrainAction | null {
  const schemas: Record<string, z.ZodTypeAny> = { save_item: SaveItem, update_item: UpdateItem, set_mode: SetMode, log_spend: LogSpend, edit_spend: EditSpend };
  const schema = schemas[name];
  if (!schema) return null;
  const parsed = schema.safeParse(
    name === "save_item" ? fillNulls(input, SAVE_ITEM_NESTED)
      : name === "log_spend" || name === "edit_spend" ? fillShape(input, (schema as z.ZodObject<z.ZodRawShape>).shape) : input,
  );
  if (!parsed.success) return null;
  return { tool: name, input: parsed.data } as BrainAction;
}

/** Missing optional fields on the spend tools count as null. */
function fillShape(input: unknown, shape: Record<string, unknown>): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const out: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const key of Object.keys(shape)) if (out[key] === undefined) out[key] = null;
  return out;
}

const SAVE_ITEM_NESTED = { fit: ["minutes", "energy", "where", "with", "cost"], progress: ["current", "total", "unit", "stage"] };

/**
 * save_item is not a strict tool (too many nullable fields for the API's strict-mode limit), so the
 * model may leave out fields it has nothing for. Treat a missing optional field as null.
 */
function fillNulls(input: unknown, nested: Record<string, string[]>): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const out: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const key of Object.keys(SaveItem.shape)) if (out[key] === undefined) out[key] = null;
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
