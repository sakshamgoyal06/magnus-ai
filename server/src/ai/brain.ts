import { z } from "zod";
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

export type BrainAction =
  | { tool: "save_item"; input: SaveItem }
  | { tool: "update_item"; input: UpdateItem }
  | { tool: "set_mode"; input: SetMode };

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
  const schema = name === "save_item" ? SaveItem : name === "update_item" ? UpdateItem : name === "set_mode" ? SetMode : null;
  if (!schema) return null;
  const parsed = schema.safeParse(input);
  if (!parsed.success) return null;
  return { tool: name, input: parsed.data } as BrainAction;
}
