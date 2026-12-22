import { LIST_PILLAR, type ListName } from "../domain/types.js";
import type { BrainInput, BrainOutput, LogSpend, SaveItem } from "./brain.js";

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
const RISKY = /\b(every|daily|weekly|roz|rozana|har|next\s+time|agli\s+baar|remind|reminder|tomorrow|today|tonight|kal|aaj|parso|baje|at\s+\d|\d\s*(am|pm)|on\s+(mon|tue|wed|thu|fri|sat|sun)|next\s+week|by\s+\w+day|with\s+|ke\s+saath|for\s+\w+|done|finished|started|paused|page|chapter|episode|sick|away|crunch|mood|call|meet)\b/i;

// Two things in one add ("add X and Y to watch", "X, Y to songs"): the model splits them; code would keep one title.
const JOINED = /,|&|\s(and|aur|plus)\s/i;

const clean = (s: string) => s.trim().replace(/^["“'‘]|["”'’]$/g, "").replace(/[.!]+$/, "").trim();

function listItem(title: string, list: ListName, words: string): SaveItem {
  return {
    type: list === "ideas" ? "idea" : "list_item", title, list, original_text: words, pillar: LIST_PILLAR[list] ?? null, confidence: 1,
    due_date: null, remind_at: null, event_start: null, event_end: null, person: null, place: null, notes: null,
    group: null, poem_seed: null, url: null, goal_id: null, fit: null, progress: null,
  };
}

function shopping(title: string, words: string, group: string | null): SaveItem {
  return {
    type: "shopping", title, list: null, original_text: words, pillar: null, due_date: null, remind_at: null,
    event_start: null, event_end: null, person: null, place: null, notes: null, group, poem_seed: null, url: null,
    goal_id: null, fit: null, progress: null, confidence: 1,
  };
}

// "add silk scarf to gifts for mom", "goa trip: try Gunpowder" for a list they made themselves.
const ADD_TO_ANY = /^(?:please\s+)?(?:add|save|put)\s+(.{1,120}?)\s+(?:to|in|on|into)\s+(?:my\s+|the\s+)?(.{1,60}?)(?:\s+list)?[.!]?$/i;
const PREFIX_ANY = /^([^:\n]{2,40}?)(?:\s+list)?\s*:\s*(.{1,200})$/i;
const nameKey = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b(my|the|list)\b/g, " ").replace(/\s+/g, " ").trim();

function customList(said: string, lists: { slug: string; name: string }[]): string | null {
  const k = nameKey(said);
  const hit = lists.find((l) => nameKey(l.name) === k || l.slug.replace(/-/g, " ") === k);
  return hit && !LIST_WORDS[k] ? hit.slug : null;
}

export function fastPath(input: Pick<BrainInput, "text" | "images" | "sharedUrl" | "organize">): BrainOutput | null {
  const words = input.text?.trim();
  if (!words || input.images.length || input.sharedUrl) return null;
  if (words.includes("\n") || words.length > 160) return null;

  // Lists they made themselves, by exact name. Anything about people goes to the model.
  const own = input.organize?.lists.filter((l) => !(LIST_WORDS as Record<string, string>)[l.slug]) ?? [];
  if (own.length) {
    let c = words.match(ADD_TO_ANY);
    let slug = c ? customList(c[2]!, own) : null;
    let title = c && slug ? clean(c[1]!) : null;
    if (!slug) {
      c = words.match(PREFIX_ANY);
      slug = c ? customList(c[1]!, own) : null;
      title = c && slug ? clean(c[2]!) : null;
    }
    if (slug && title && !RISKY.test(title) && !JOINED.test(title)) {
      return { actions: [{ tool: "save_item", input: { ...listItem(title, slug, words), type: "list_item", pillar: null } }], reply: null, invalid: 0, model: "code" };
    }
  }

  let m = words.match(ADD_TO);
  if (m) {
    const title = clean(m[1]!);
    const list = LIST_WORDS[m[2]!.toLowerCase().replace(/\s+/g, " ")];
    if (!list || !title || RISKY.test(title) || JOINED.test(title)) return null;
    return { actions: [{ tool: "save_item", input: listItem(title, list, words) }], reply: null, invalid: 0, model: "code" };
  }
  m = words.match(PREFIX);
  if (m) {
    const list = LIST_WORDS[m[1]!.toLowerCase().replace(/\s+/g, " ")];
    const title = clean(m[2]!);
    if (!list || !title || RISKY.test(title) || JOINED.test(title)) return null;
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
  const spend = quickSpend(words);
  if (spend) return { actions: [{ tool: "log_spend", input: spend }], reply: null, invalid: 0, model: "code" };
  return null;
}

// "450 chai", "₹1200 petrol", "spent 300 on auto", "auto 80", "2k grocery". Anything more goes to the model.
const AMT = "(?:₹|rs\\.?\\s*|inr\\s*)?(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s*(k)?";
const SPEND_FIRST = new RegExp(`^(?:spent|paid)?\\s*${AMT}\\s+(?:(?:on|for)\\s+)?([a-z][a-z .'&-]{1,24}?)(?:\\s+(?:ka|ki|ke|pe))?$`, "i");
const SPEND_LAST = new RegExp(`^([a-z][a-z .'&-]{1,24}?)\\s*[-:]?\\s*${AMT}$`, "i");
const UNITS = /\b(min|mins|minutes?|hours?|hrs?|km|kms|kg|kgs|pages?|reps?|steps?|times|days?|weeks?|months?|years?|pushups?|squats?|glass(es)?|litres?|l|ml|cal|kcal|calories|percent|%)\b/i;
const SPEND_WORDS: [RegExp, LogSpend["category"]][] = [
  [/^(chai|tea|coffee|lunch|dinner|breakfast|snacks?|nashta|swiggy|zomato|pizza|burger|momos|drinks?|beer)$/i, "food"],
  [/^(auto|cab|taxi|metro|bus|train|uber|ola|rapido|parking|toll)$/i, "travel"],
  [/^(petrol|diesel|fuel|cng)$/i, "fuel"],
  [/^(grocery|groceries|sabzi|vegetables|veggies|fruits?|milk|doodh|blinkit|zepto|instamart|bigbasket|kirana)$/i, "groceries"],
  [/^(rent)$/i, "rent"],
  [/^(recharge|electricity|bijli|wifi|internet|broadband|gas|water bill|phone bill)$/i, "bills"],
  [/^(medicine|medicines|dawai|doctor|pharmacy|chemist)$/i, "health"],
  [/^(movie|movies|netflix|spotify|concert)$/i, "entertainment"],
  [/^(haircut|salon|laundry)$/i, "personal"],
  [/^(gift|gifts)$/i, "gifts"],
];
const BRANDS = /^(swiggy|zomato|uber|ola|rapido|blinkit|zepto|instamart|bigbasket|netflix|spotify|amazon|flipkart|myntra)$/i;

export function quickSpend(words: string): LogSpend | null {
  if (words.length > 40 || RISKY.test(words) || UNITS.test(words)) return null;
  const hasCurrency = /₹|\brs\b|\brs\.|\binr\b|^spent\b|^paid\b/i.test(words);
  let m = words.match(SPEND_FIRST);
  let amountText: string, k: string | undefined, what: string;
  if (m) [, amountText, k, what] = m as unknown as [string, string, string | undefined, string];
  else {
    m = words.match(SPEND_LAST);
    if (!m) return null;
    [, what, amountText, k] = m as unknown as [string, string, string, string | undefined];
  }
  what = clean(what).toLowerCase();
  if (what.split(/\s+/).length > 3 || LIST_WORDS[what]) return null;
  const amount = Number(amountText.replace(/,/g, "")) * (k ? 1000 : 1);
  if (!Number.isFinite(amount) || amount < 10 || amount > 500000) return null;
  const known = SPEND_WORDS.find(([re]) => re.test(what));
  if (!known && !hasCurrency) return null;
  return {
    amount, merchant: BRANDS.test(what) ? what[0].toUpperCase() + what.slice(1) : null, reason: BRANDS.test(what) ? null : what,
    notes: null, category: known?.[1] ?? null, spent_on: null, paid_via: null, my_share: null, split_with: null, essential: null,
    direction: "debit", original_text: words,
  };
}
