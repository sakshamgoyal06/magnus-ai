import { LIST_PILLAR, type ListName } from "../domain/types.js";
import type { BrainInput, BrainOutput, SaveItem } from "./brain.js";

/**
 * Tier 0: captures simple enough to file with plain code, no model call and no cost.
 * Deliberately narrow. Anything with a time, a date, a person, a photo, a link, or words it
 * doesn't recognise goes to the model instead, because a wrong guess costs more than a Haiku call.
 */
const LIST_WORDS: Record<string, ListName> = {
  watch: "watch", watchlist: "watch", movies: "watch", movie: "watch", films: "watch", film: "watch", shows: "watch", show: "watch",
  read: "read", reading: "read", books: "read", book: "read", "reading list": "read",
  songs: "songs", song: "songs", music: "songs", playlist: "songs",
  ideas: "ideas", idea: "ideas",
  poetry: "poetry", poems: "poetry", poem: "poetry",
  stories: "stories", story: "stories",
  travel: "travel", trips: "travel", places: "travel",
  food: "food", restaurants: "food", "places to eat": "food",
  wishlist: "wishlist", "wish list": "wishlist",
};
const LIST_ALT = Object.keys(LIST_WORDS).sort((a, b) => b.length - a.length).map((w) => w.replace(/ /g, "\\s+")).join("|");

// "add Past Lives to watch", "put Dune in my reading list", "save Kesariya to songs"
const ADD_TO = new RegExp(`^(?:please\\s+)?(?:add|save|put)\\s+(.{1,120}?)\\s+(?:to|in|on|into)\\s+(?:my\\s+|the\\s+)?(${LIST_ALT})(?:\\s+list)?[.!]?$`, "i");
// "watch: Past Lives", "books - Atomic Habits"
const PREFIX = new RegExp(`^(${LIST_ALT})(?:\\s+list)?\\s*[:\\-–]\\s*(.{1,200})$`, "i");
// "buy milk", "buy milk, eggs and atta", "shopping: milk, eggs"
const BUY = /^(?:buy|get|shopping\s*[:\-–])\s+(.{1,200})$/i;

// Words that mean the capture carries more than a plain add: leave it to the model.
const RISKY = /\b(remind|reminder|tomorrow|today|tonight|kal|aaj|parso|baje|at\s+\d|\d\s*(am|pm)|on\s+(mon|tue|wed|thu|fri|sat|sun)|next\s+week|by\s+\w+day|with\s+|ke\s+saath|for\s+\w+|done|finished|started|paused|page|chapter|episode|sick|away|crunch|mood|call|meet)\b/i;

const clean = (s: string) => s.trim().replace(/^["“'‘]|["”'’]$/g, "").replace(/[.!]+$/, "").trim();

function listItem(title: string, list: ListName, words: string): SaveItem {
  return {
    type: list === "ideas" ? "idea" : "list_item", title, list, original_text: words, pillar: LIST_PILLAR[list],
    due_date: null, remind_at: null, event_start: null, event_end: null, person: null, place: null, notes: null,
    group: null, poem_seed: null, url: null, goal_id: null, fit: null, progress: null,
  };
}

function shopping(title: string, words: string, group: string | null): SaveItem {
  return {
    type: "shopping", title, list: null, original_text: words, pillar: null, due_date: null, remind_at: null,
    event_start: null, event_end: null, person: null, place: null, notes: null, group, poem_seed: null, url: null,
    goal_id: null, fit: null, progress: null,
  };
}

export function fastPath(input: Pick<BrainInput, "text" | "images" | "sharedUrl">): BrainOutput | null {
  const words = input.text?.trim();
  if (!words || input.images.length || input.sharedUrl) return null;
  if (words.includes("\n") || words.length > 160) return null;

  let m = words.match(ADD_TO);
  if (m) {
    const title = clean(m[1]!);
    const list = LIST_WORDS[m[2]!.toLowerCase().replace(/\s+/g, " ")];
    if (!list || !title || RISKY.test(title)) return null;
    return { actions: [{ tool: "save_item", input: listItem(title, list, words) }], reply: null, invalid: 0, model: "code" };
  }
  m = words.match(PREFIX);
  if (m) {
    const list = LIST_WORDS[m[1]!.toLowerCase().replace(/\s+/g, " ")];
    const title = clean(m[2]!);
    if (!list || !title || RISKY.test(title)) return null;
    return { actions: [{ tool: "save_item", input: listItem(title, list, words) }], reply: null, invalid: 0, model: "code" };
  }
  m = words.match(BUY);
  if (m && !RISKY.test(m[1]!)) {
    const things = m[1]!.split(/\s*,\s*|\s+and\s+|\s+aur\s+/i).map(clean).filter(Boolean);
    if (!things.length || things.length > 12 || things.some((t) => t.split(/\s+/).length > 5)) return null;
    const group = things.length > 1 ? "shopping" : null;
    return {
      actions: things.map((t) => ({ tool: "save_item" as const, input: shopping(t, words, group) })),
      reply: null, invalid: 0, model: "code",
    };
  }
  return null;
}
