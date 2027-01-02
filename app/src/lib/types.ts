import type { PathView } from "./path";
import type { Routine } from "./rhythm";
import type { Spend } from "./spends";
import type { Pillar } from "./theme";
export type { Pillar };

/** The starter lists everyone has. People add their own, so a list is any slug ("gift-ideas"). */
export const LISTS = ["watch", "songs", "read", "ideas", "poetry", "stories", "travel", "food", "wishlist"] as const;
export type StarterList = (typeof LISTS)[number];
export type ListName = string;
export type Status = "active" | "doing" | "paused" | "done" | "dropped";
export type ItemType = "todo" | "reminder" | "event" | "moment" | "shopping" | "list_item" | "idea" | "follow_up" | "decision" | "waiting_on"
  | "memory" | "principle" | "question";
export type ModeKind = "mvd" | "sick" | "crunch" | "away" | "low_mood";
export type PauseReason = "no_time" | "waiting_on_someone" | "not_the_season" | "lost_interest" | "blocked" | "mode" | "other";
export type Rating = "loved" | "fine" | "not_for_me";

export interface Progress { current?: number; total?: number; unit?: string; stage?: string }
export interface Fit { minutes?: number; energy?: "low" | "medium" | "high"; where?: "home" | "out"; with?: string; cost?: string; tags?: string[] }
export type ResumeTrigger = { kind: "date"; on: string } | { kind: "mode_end"; modeId: string } | { kind: "person"; who: string };

export interface Item {
  id: string; capture_id: string | null; type: ItemType; list: ListName | null; title: string;
  original_text: string | null; notes: string | null; pillar: Pillar | null; status: Status; someday: boolean;
  progress: Progress | null; pause_reason: PauseReason | null; pause_note: string | null; resume_trigger: ResumeTrigger | null;
  paused_at: string | null; due_date: string | null; remind_at: string | null; event_start: string | null; event_end: string | null;
  person: string | null; place: string | null; source: string; source_detail: string | null; url: string | null;
  /** The saved place this happens at, when there is one (see Places). */
  place_id?: string | null;
  /** Photos kept with it (paths, oldest first) and a short-lived link for each. */
  photos?: string[]; photo_links?: Record<string, string>;
  cover_url: string | null; fit: Fit | null; rating: Rating | null; quiet?: boolean; done_note: string | null; group_id: string | null;
  parent_id: string | null; goal_id: string | null; moved_count: number; completed_at: string | null;
  deleted_at: string | null; created_at: string; updated_at: string;
  google_event_id?: string | null; google_event_link?: string | null;
  youtube_video_id?: string | null; youtube_playlist_item_id?: string | null;
  /** How sure Magnus was about where this went (0..1), who placed it, and where else it could go. */
  confidence?: number | null; routed_by?: string | null;
  alternatives?: { list: string | null; type: ItemType }[] | null;
  /** Magnus couldn't tell: waiting in the Unsorted tray on Today. */
  needs_sort?: boolean;
}

export type ListTemplate = "media" | "place" | "shopping" | "checklist" | "notes";
export interface List {
  id: string; slug: string; name: string; description: string | null; template: ListTemplate; icon: string | null;
  pillar: Pillar | null; starter: boolean; archived_at: string | null;
}
export interface ListSummary extends List { want: number; doing: number; done_this_year: number; /** Ever. Missing from an older server. */ done?: number }

export type PersonRole = "with" | "for" | "about" | "owed_by" | "seen" | "wants";
export interface Person {
  id: string; name: string; aliases: string[]; relation: string | null; birthday: string | null; notes: string | null; tastes: string | null;
  /** Where their photo is kept, and a link to it that runs out. */
  photo?: string | null; photo_link?: string;
  created_at: string; updated_at: string;
}
export interface ItemPerson { item_id: string; person_id: string; role: PersonRole; name: string }
export interface CardPerson { name: string; role: PersonRole; added: boolean }
export interface Lesson { id: string; words: string; from_type: string | null; from_list: string | null; to_type: string | null; to_list: string | null; created_at: string }

export type Card =
  | {
      kind: "saved"; item: Item; people?: ItemPerson[]; newList?: { slug: string; name: string } | null;
      /** Why the server marked this filing worth a look. */
      check?: ("date" | "new_person" | "new_list" | "close_call")[];
      /** They didn't say when; Magnus picked the date. */
      whenGuessed?: boolean;
    }
  /** "Plan my day": the day as it stands, opened in the planner. */
  | { kind: "plan"; day: string; label: string; headline: string; line: string | null; level: "easy" | "full" | "over"; locked: boolean; rows: { from: string; title: string }[]; more: number }
  | { kind: "duplicate"; item: Item; existing: Item; people?: CardPerson[] }
  | { kind: "moved"; item: Item; from: { list: string | null; type: string }; newList?: { slug: string; name: string } | null }
  | { kind: "people"; item: Item; changes: CardPerson[] }
  | { kind: "person"; person: Person; created: boolean }
  | { kind: "updated"; item: Item; action: string }
  | { kind: "mode"; mode: { id: string; kind: ModeKind; starts_on?: string; ends_on: string; label: string }; pausedCount: number; ended?: boolean }
  | { kind: "moment_fallback"; item: Item }
  /** A write-up of their day, kept straight in the journal. */
  | { kind: "journal"; text: string; entryId?: string; counted?: import("./weekBook").Counted[] }
  /** Something they do on some days, or time that's taken, made or changed from chat. */
  | { kind: "routine"; routine: Routine; action: "created" | "updated" | "stopped" }
  | {
      kind: "spend"; spend: Spend; outcome: "added" | "merged" | "possible_duplicate" | "edited" | "deleted";
      bankAmount?: number; saidAmount?: number; sender?: string | null; duplicateOf?: Spend | null;
    }
  /** What they did for a goal: a line of a poem, a number, a finished book. */
  | {
      kind: "goal"; goalId: string; title: string; pillar: Pillar; logId: string | null; piece: { id: string; title: string } | null; finished: boolean;
      note: string | null; amount: number | null; ticked: boolean; milestone: string | null; line: string | null; reached: string[];
    }
  /** A spot pinned where the phone was ("this is where I parked"). */
  | { kind: "place"; place: Place; created: boolean; item?: Item }
  /** "Pin this" when the phone didn't send where it is: tap Pin where I am. */
  | { kind: "place_pin"; name: string; note: string | null; itemId: string | null }
  /** What else a message told Magnus, and the few things he'd like to know. */
  | import("./learn").LearnCard
  /** Map matches to pick from. Nothing is saved until one is tapped. */
  | { kind: "place_choices"; query: string; near: string | null; choices: PlaceHit[]; itemId: string | null; itemTitle: string | null; error?: string | null };

export interface CaptureResult {
  captureId: string; status: "processed" | "failed"; transcript: string | null; reply: string | null; cards: Card[]; error?: string;
}

export interface Goal {
  id: string; pillar: Pillar; title: string; why: string | null; measure: string | null; target: number | null;
  current: number | null; unit: string | null; due_date: string | null; status: "focus" | "waiting" | "done" | "dropped"; gap?: number;
  /** Chosen in the New Year journey or when it was locked in. */
  minimum?: string | null; fail_safe?: { if: string; then: string } | null;
}

/** What Magnus should know: "about" (who you are) and, per pillar, where you are, what matters, anything else. */
export type ProfileTopic = "about" | Pillar;
export interface ProfileNote { topic: ProfileTopic; now_text: string | null; matters: string | null; know: string | null; updated_at?: string }

export interface DayTimes { wake: string; workStart: string; workEnd: string; brief: string; shutdown: string }
export interface Season {
  id: string; north_star: string | null; pillar_order: Pillar[];
  non_negotiables: { title: string; when: string; pillar?: Pillar }[]; joy_picks: string[]; day: DayTimes;
  set_on: string; review_on: string;
}

export interface Mode { id: string; kind: ModeKind; starts_on: string; ends_on: string; place: string | null; note: string | null; label: string }

export interface Today {
  today: string; comingBack: boolean; daysAway: number; healthScore: number | null; dayMode: "push" | "steady" | "recover" | null;
  planApprovedAt: string | null; mode: Mode | null; nextMode?: Mode | null; /** Slipped things a quiet mode keeps off the screen. */ waiting?: number; mvdStreak: number; northStar: string | null; pillarOrder: Pillar[];
  focus: Goal[]; focusItems: Item[]; due: Item[]; resumed: Item[]; setupDone: boolean;
  /** Past their day and still open (servers from 15 Dec 2026). */
  overdue?: Item[];
  /** Goals broken down and locked in (servers from 29 Dec 2026). */
  paths?: PathView[];
}

export interface WhatNowPick {
  item: Item; why: string; kind: "task" | "joy"; lighter: boolean; minutes: number;
  /** Servers from 15 Dec 2026: the small first action for a vague item, and whether this pick is a try-out. */
  firstStep?: string | null; reasons?: string[]; explore?: boolean;
}
/** A fact What now assumed (place, free time, energy, company). Tapping it changes it to next. */
export interface WhatNowFact { key: "place" | "free" | "energy" | "company"; label: string; value: string | number | null; next: string | number | null; from: string }
export interface WhatNowResult { pick: WhatNowPick | null; logId?: string | null; facts?: WhatNowFact[]; why?: string | null; firstStep?: string | null }
export interface WhatNowSignals { place?: string | null; battery?: number | null; moving?: boolean | null; headphones?: boolean | null }
export interface WhatNowOverrides { energy?: "low" | "medium" | "high"; place?: string; minutesFree?: number; alone?: boolean }
export interface WhatNowProfile {
  summary: string[]; updatedAt: string | null;
  stats: { shown: number; taken: number; skipped: number; finished: number; flips: number };
  leanings: { text: string; likes: boolean }[];
}

export interface Week {
  start: string; end: string; coming: Item[]; done: Item[]; waiting: Item[]; someday: Item[]; moved: Item[];
  focus: { pillar: Pillar | null; minutes: number; rounds: number }[];
}

export interface Status_ { ok: boolean; today: string; timeZone: string; items: number; imported: number; lists: number; goals: number; setupDone: boolean; speechToText: boolean }

export const LIST_META: Record<StarterList, { label: string; pillar: Pillar; verb: string; unit?: string }> = {
  watch: { label: "Watch", pillar: "joy", verb: "Watching" },
  songs: { label: "Songs", pillar: "joy", verb: "On repeat" },
  read: { label: "Read", pillar: "wisdom", verb: "Reading", unit: "pages" },
  ideas: { label: "Ideas", pillar: "wealth", verb: "Building" },
  poetry: { label: "Poetry", pillar: "joy", verb: "Writing" },
  stories: { label: "Stories", pillar: "joy", verb: "Writing" },
  travel: { label: "Travel", pillar: "joy", verb: "Planning" },
  food: { label: "Food", pillar: "joy", verb: "Trying" },
  wishlist: { label: "Wishlist", pillar: "joy", verb: "Saving for" },
};

export const MODE_META: Record<ModeKind, { label: string; days: number; blurb: string }> = {
  away: { label: "Vacation", days: 3, blurb: "Routines, chores and work pause. No goal checks." },
  sick: { label: "Sick", days: 3, blurb: "Routines and work pause, no evening nudge. Rest is the plan." },
  low_mood: { label: "Low mood", days: 2, blurb: "Lighter suggestions. Nothing far off nags you." },
  crunch: { label: "Crunch", days: 5, blurb: "Work and must-dos only. Wisdom and Joy wait." },
  mvd: { label: "Minimum viable day", days: 1, blurb: "Just today. Three small things, nothing else counts against you." },
};

export const PAUSE_LABEL: Record<PauseReason, string> = {
  no_time: "No time right now", waiting_on_someone: "Waiting on someone", not_the_season: "Not the season",
  lost_interest: "Lost interest", blocked: "Blocked", mode: "Paused by a mode", other: "Other",
};

// ---------- YouTube / YouTube Music ----------
export type JoyList = "watch" | "songs";
export type JoyMood = "low" | "calm" | "happy" | "focused" | "energetic" | "tired";
export interface JoyPick { item: Item; minutes: number; why: string; playUrl: string; app: "youtube" | "ytmusic" }
export interface JoyPicks {
  picks: JoyPick[];
  context: { mode: string | null; energy: "low" | "medium" | "high"; mood: string | null; partOfDay: "morning" | "afternoon" | "evening" | "night" };
}
export interface YouTubePlaylistLink { id: string; url: string; musicUrl: string }
export interface YouTubeStatus { connected: boolean; playlists: { watch: YouTubePlaylistLink | null; songs: YouTubePlaylistLink | null } }
export interface YouTubeMix { playlistId: string; title: string; url: string; musicUrl: string; items: Item[]; missed: string[] }

/** What the app calls each kind of thing. */
export const TYPE_LABEL: Record<ItemType, string> = {
  todo: "Todo", reminder: "Reminder", event: "Event", moment: "Moment", shopping: "Shopping", list_item: "List entry",
  idea: "Idea", follow_up: "Follow-up", decision: "Decision", waiting_on: "Waiting on",
  memory: "Memory", principle: "Principle", question: "Open question",
};

export const ROLE_LABEL: Record<PersonRole, string> = {
  with: "with", for: "for", about: "about", owed_by: "owed by", seen: "has seen", wants: "wants",
};

// ---------- Weekly close: On my mind, the Sunday sweep, Ask (servers from 20 Dec 2026) ----------
export type MindGroupKey = "overdue" | "today" | "week" | "later" | "person" | "waiting" | "someday" | "no_way_back";
export interface MindItem extends Item { back_on: string | null; back_with: string | null; group: MindGroupKey }
export interface MindView { today: string; total: number; groups: { key: MindGroupKey; title: string; line: string; items: MindItem[] }[] }
export interface SweepRecord { week: string; mindClear: number; note: string | null; at: string }
export interface Sweep {
  today: string; from: string;
  week: { captures: number; daysCaptured: number; filed: number; done: number };
  cameIn: MindItem[]; open: MindItem[]; coming: MindItem[];
  done: SweepRecord | null; history: SweepRecord[];
}
export interface AskResult {
  q: string;
  items: Item[];
  people: { id: string; name: string; aliases: string[]; relation: string | null; birthday: string | null; notes: string | null; tastes: string | null }[];
  journal: { id: string; entry_date: string; text: string; summary: string | null }[];
  spends: { id: string; amount: number; direction: string; merchant: string | null; category: string; spent_at: string }[];
  chat: { id: string; captured_at: string; said: string; reply: string | null }[];
}

// ---------- places ----------
export type PlaceKind = "pin" | "place" | "home" | "work";
export interface Place {
  id: string; name: string; kind: PlaceKind; source: string; lat: number; lng: number; address: string | null;
  google_place_id: string | null; maps_url: string | null; radius: number; note: string | null; updated_at: string; created_at: string;
}
export interface PlaceHit {
  googlePlaceId: string; name: string; address: string | null; type: string | null; lat: number; lng: number; mapsUrl: string | null; distanceM?: number | null;
}
export type TravelMode = "drive" | "two_wheeler" | "walk";
export interface RouteStop {
  key: string; title: string; placeName: string; lat: number; lng: number; at?: string | null; itemId?: string | null;
  placeId?: string | null; googlePlaceId?: string | null; stayMin?: number | null;
  order: number; arriveAt: string; leaveAt: string; travelMin: number; distanceM: number; late: boolean;
}
export interface DayRoute {
  stops: RouteStop[]; polyline: string | null; totalMin: number; totalKm: number; leaveBy: string | null;
  navigateUrl: string; mode: TravelMode; estimated: boolean;
}
