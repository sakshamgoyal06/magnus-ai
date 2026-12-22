import type { IconName } from "./glyphs";
import type { ItemType, List, ModeKind } from "../types";

/** Which icon stands for a list, a kind of item or a mode. Icons live in the app; the server's emoji only hints. */

export const TYPE_ICON: Record<ItemType, IconName> = {
  todo: "list-checks", reminder: "bell", event: "calendar-dots", moment: "flower", shopping: "basket", list_item: "folder",
  idea: "lightbulb", follow_up: "phone", decision: "scales", waiting_on: "hourglass-medium",
  memory: "note", principle: "anchor-simple", question: "question",
};

export const MODE_ICON: Record<ModeKind, IconName> = {
  mvd: "battery-low", sick: "thermometer-hot", crunch: "lightning", away: "suitcase-rolling", low_mood: "cloud-rain",
};

const STARTER: Record<string, IconName> = {
  watch: "film-slate", songs: "music-notes", read: "books", ideas: "lightbulb", poetry: "feather", stories: "book-open",
  travel: "airplane-tilt", food: "bowl-steam", wishlist: "gift",
};

/** First match wins, so the narrower words come first. Tried on the list's slug and name. */
const WORDS: [RegExp, IconName][] = [
  [/\b(podcasts?|audiobooks?)\b/, "headphones"],
  [/\b(movies?|films?|shows?|series|anime|watch)\b/, "film-slate"],
  [/\b(songs?|music|playlists?|gaane|albums?)\b/, "music-notes"],
  [/\b(books?|read|reading|articles?|papers?)\b/, "books"],
  [/\b(poems?|poetry|shayari|lyrics)\b/, "feather"],
  [/\b(quotes?|lines?|sayings?)\b/, "quotes"],
  [/\b(stor(y|ies)|essays?|blogs?|writing)\b/, "book-open"],
  [/\b(ideas?|startups?|side projects?)\b/, "lightbulb"],
  [/\b(grocer(y|ies)|ration|sabzi|kirana)\b/, "basket"],
  [/\b(shopping|to buy|buy)\b/, "shopping-cart"],
  [/\b(gifts?|wishlist|wish list|birthdays?)\b/, "gift"],
  [/\b(restaurants?|food|recipes?|khana|cook(ing)?|eat)\b/, "bowl-steam"],
  [/\b(cafes?|coffee|chai)\b/, "coffee"],
  [/\b(travel|trips?|flights?|holidays?|vacations?)\b/, "airplane-tilt"],
  [/\b(pack(ing)?|luggage)\b/, "suitcase-rolling"],
  [/\b(treks?|hikes?|mountains?)\b/, "mountains"],
  [/\b(places?|spots?|cities)\b/, "map-pin"],
  [/\b(gym|workouts?|exercises?|fitness)\b/, "barbell"],
  [/\b(medicines?|doctors?|health|tests?)\b/, "first-aid"],
  [/\b(games?|gaming)\b/, "game-controller"],
  [/\b(art|design|paint(ing)?s?|craft)\b/, "paint-brush"],
  [/\b(code|coding|apps?|tools?|software)\b/, "code"],
  [/\b(garden|plants?)\b/, "plant"],
  [/\b(home|house|ghar|repairs?|fix(es)?)\b/, "wrench"],
  [/\b(photos?|pictures?)\b/, "camera"],
  [/\b(courses?|learn(ing)?|study|class(es)?)\b/, "graduation-cap"],
  [/\b(money|invest(ments?|ing)?|stocks?)\b/, "trend-up"],
  [/\b(work|office|career|jobs?)\b/, "buildings"],
  [/\b(people|friends|family)\b/, "users"],
  [/\b(notes?|misc|random)\b/, "note"],
];

/** The emoji Magnus gave a list when it was made, for lists whose name says little. */
const EMOJI: Record<string, IconName> = {
  "🎬": "film-slate", "📺": "film-slate", "🎵": "music-notes", "🎶": "music-notes", "🎧": "headphones", "📚": "books", "📖": "book-open",
  "💡": "lightbulb", "🪶": "feather", "✍": "feather", "🧭": "airplane-tilt", "✈": "airplane-tilt", "🍜": "bowl-steam", "🍽": "bowl-steam",
  "🎁": "gift", "🛒": "shopping-cart", "🛍": "shopping-cart", "🏋": "barbell", "🎮": "game-controller", "🎨": "paint-brush", "🌱": "plant",
  "🏠": "wrench", "☕": "coffee", "📍": "map-pin", "🎒": "suitcase-rolling", "💰": "trend-up", "💻": "code", "📷": "camera", "✅": "list-checks",
};

const TEMPLATE: Record<List["template"], IconName> = { media: "play", place: "map-pin", shopping: "shopping-cart", checklist: "list-checks", notes: "note" };

export function listIcon(slug: string, name?: string | null, emoji?: string | null, template?: List["template"]): IconName {
  if (STARTER[slug]) return STARTER[slug]!;
  const words = `${slug.replace(/-/g, " ")} ${name ?? ""}`.toLowerCase();
  for (const [re, icon] of WORDS) if (re.test(words)) return icon;
  const hint = emoji ? EMOJI[emoji.replace(/\uFE0F/g, "").trim()] : undefined;
  return hint ?? (template ? TEMPLATE[template] : "folder");
}
