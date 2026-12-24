import { z } from "zod";

export const PILLARS = ["health", "wealth", "wisdom", "joy"] as const;
export const Pillar = z.enum(PILLARS);
export type Pillar = z.infer<typeof Pillar>;

export const ITEM_TYPES = [
  "todo", "reminder", "event", "moment", "shopping", "list_item",
  "idea", "follow_up", "decision", "waiting_on",
  "memory", "principle", "question",
] as const;
export const ItemType = z.enum(ITEM_TYPES);
export type ItemType = z.infer<typeof ItemType>;

/** The starter lists everyone has. Ideas, poetry and stories are lists too. People add their own. */
export const LISTS = ["watch", "songs", "read", "ideas", "poetry", "stories", "travel", "food", "wishlist"] as const;
export type StarterList = (typeof LISTS)[number];
/** A list's slug: a starter list or one the person named ("gift-ideas", "goa-trip"). */
export const ListName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export type ListName = string;

export const STATUSES = ["active", "doing", "paused", "done", "dropped"] as const;
export const Status = z.enum(STATUSES);
export type Status = z.infer<typeof Status>;

export const PAUSE_REASONS = [
  "no_time", "waiting_on_someone", "not_the_season", "lost_interest", "blocked", "mode", "other",
] as const;
export const PauseReason = z.enum(PAUSE_REASONS);
export type PauseReason = z.infer<typeof PauseReason>;

export const ResumeTrigger = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("date"), on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
  z.object({ kind: z.literal("mode_end"), modeId: z.string() }),
  z.object({ kind: z.literal("person"), who: z.string().min(1) }),
]);
export type ResumeTrigger = z.infer<typeof ResumeTrigger>;

export const Progress = z.object({
  current: z.number().optional(),
  total: z.number().optional(),
  unit: z.string().optional(),
  stage: z.string().optional(),
});
export type Progress = z.infer<typeof Progress>;

export const Energy = z.enum(["low", "medium", "high"]);
export const Fit = z.object({
  minutes: z.number().int().positive().optional(),
  energy: Energy.optional(),
  where: z.enum(["home", "out"]).optional(),
  with: z.string().optional(),
  cost: z.string().optional(),
  tags: z.array(z.string()).optional(),
  /** What doing it takes: phone (doable on the phone), laptop, out (go somewhere), person (someone else), quiet (a calm block). */
  needs: z.array(z.enum(["phone", "laptop", "out", "person", "quiet"])).optional(),
  /** No clear finished state ("work on portfolio"): What now offers first_step instead of the whole thing. */
  vague: z.boolean().optional(),
  /** The first concrete action, 10 minutes or less, in the person's language. */
  first_step: z.string().max(200).optional(),
});
export const NEEDS = ["phone", "laptop", "out", "person", "quiet"] as const;
export type Need = (typeof NEEDS)[number];
export type Fit = z.infer<typeof Fit>;

export const Rating = z.enum(["loved", "fine", "not_for_me"]);
export type Rating = z.infer<typeof Rating>;

export const MODE_KINDS = ["mvd", "sick", "crunch", "away", "low_mood"] as const;
export const ModeKind = z.enum(MODE_KINDS);
export type ModeKind = z.infer<typeof ModeKind>;

export const Source = z.enum(["text", "voice", "photo", "share", "import", "app"]);
export type Source = z.infer<typeof Source>;

export interface Item {
  id: string;
  capture_id: string | null;
  google_event_id?: string | null;
  google_event_link?: string | null;
  youtube_video_id?: string | null;
  youtube_playlist_item_id?: string | null;
  gmail_draft_id?: string | null;
  gmail_draft_link?: string | null;
  type: ItemType;
  list: ListName | null;
  title: string;
  original_text: string | null;
  notes: string | null;
  pillar: Pillar | null;
  status: Status;
  someday: boolean;
  progress: Progress | null;
  pause_reason: PauseReason | null;
  pause_note: string | null;
  resume_trigger: ResumeTrigger | null;
  paused_at: string | null;
  due_date: string | null;
  remind_at: string | null;
  event_start: string | null;
  event_end: string | null;
  person: string | null;
  place: string | null;
  /** The saved place this happens at (places table), when there is one. */
  place_id?: string | null;
  source: Source;
  source_detail: string | null;
  url: string | null;
  cover_url: string | null;
  /** Photos kept with it: storage paths, oldest first. Missing until item_photos.sql has been run. */
  photos?: string[];
  /** Signed links by path, added when the app is answered. Never stored. */
  photo_links?: Record<string, string>;
  fit: Fit | null;
  rating: Rating | null;
  confidence?: number | null;
  routed_by?: string | null;
  alternatives?: { list: string | null; type: ItemType }[] | null;
  needs_sort?: boolean;
  done_note: string | null;
  group_id: string | null;
  parent_id: string | null;
  goal_id: string | null;
  moved_count: number;
  completed_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Which pillar a list belongs to unless the capture says otherwise. */
export const LIST_PILLAR: Record<string, Pillar | undefined> = {
  watch: "joy", songs: "joy", read: "wisdom", ideas: "wealth", poetry: "joy",
  stories: "joy", travel: "joy", food: "joy", wishlist: "joy",
};
