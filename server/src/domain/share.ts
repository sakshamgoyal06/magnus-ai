import type { Db } from "../db/db.js";
import { listLists, type List } from "./lists.js";
import type { LinkPreview } from "./linkPreview.js";

/** A list chip on the share sheet. */
export interface ShareList { slug: string; name: string; icon: string | null; count: number }

/** How many chips the share sheet shows before "More". */
export const SHARE_CHIPS = 6;

/** When someone has shared nothing yet: the lists a shared link most often belongs on. */
const DEFAULT_ORDER = ["food", "watch", "read", "travel", "wishlist", "songs", "ideas"];

/** Words in a site, title or caption that say which starter list a link belongs on. Code only, no AI call. */
const RULES: { list: string; sites?: RegExp; words?: RegExp }[] = [
  { list: "songs", sites: /^(Spotify|YouTube Music|music\.apple\.com|gaana\.com|jiosaavn\.com|soundcloud\.com)$/ },
  { list: "watch", sites: /^(Netflix|Prime Video|Hotstar|IMDb|Letterboxd|primevideo\.com|jiocinema\.com|sonyliv\.com|zee5\.com)$/ },
  { list: "food", sites: /^(Zomato|Swiggy|eatsure\.com|dineout\.co\.in)$/ },
  { list: "read", sites: /^(Goodreads|Medium|substack\.com|.*\.substack\.com|kindle\..*)$/ },
  { list: "wishlist", sites: /^(Amazon|Flipkart|Myntra|ajio\.com|nykaa\.com|meesho\.com|croma\.com)$/ },
  { list: "travel", sites: /^(Google Maps|airbnb\.(com|co\.in)|booking\.com|makemytrip\.com|tripadvisor\..*)$/ },
  { list: "food", words: /\b(recipe|recipes|restaurant|cafe|caf[eé]|biryani|butter chicken|paneer|dessert|street food|dish|cook(ing)?|bake|baking|khana|thali|momos|pizza|burger|brunch|dhaba|eatery|foodie|kitchen)\b/i },
  { list: "travel", words: /\b(travel|trip|itinerary|trek|hike|beach|resort|homestay|hotel|weekend getaway|places to visit|ghats?|himachal|goa|ladakh|kerala|manali|rishikesh|visa)\b/i },
  { list: "watch", words: /\b(trailer|movie|film|series|season \d|episode|watch on|documentary|anime|web ?series|netflix|prime video|hotstar)\b/i },
  { list: "songs", words: /\b(song|lyrics|official audio|official music video|album|playlist|cover song|unplugged)\b/i },
  { list: "read", words: /\b(book|novel|author of|reading list|essay|newsletter|article)\b/i },
  { list: "wishlist", words: /\b(buy|price|₹|rs\.?\s?\d|deal|discount|sale|shop now|add to cart)\b/i },
];

/** Best guess of the list for a shared link, from its site and words. Null when nothing fits. */
export function guessShareList(p: Pick<LinkPreview, "site" | "title" | "caption"> | null, text: string | null, lists: Pick<List, "slug" | "name" | "description">[]): string | null {
  const have = new Set(lists.map((l) => l.slug));
  const words = [p?.title, p?.caption, text].filter(Boolean).join("\n");
  for (const r of RULES) {
    if (!have.has(r.list)) continue;
    if (r.sites && p && r.sites.test(p.site)) return r.list;
  }
  // Their own lists by name ("Date ideas", "Skincare") before the starter word rules.
  const lower = words.toLowerCase();
  const own = lists.find((l) => {
    if (DEFAULT_ORDER.includes(l.slug) || l.name.length < 3) return false;
    const name = l.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${name}($|[^\\p{L}\\p{N}])`, "u").test(lower);
  });
  if (own) return own.slug;
  for (const r of RULES) {
    if (!have.has(r.list)) continue;
    if (r.words && r.words.test(words)) return r.list;
  }
  return null;
}

/**
 * The lists to offer for a share, most used first: what they put shared links on (counted three
 * times), then what they add to most, over the last six months. A guess goes first.
 */
export async function shareLists(db: Db, guess: string | null): Promise<{ top: ShareList[]; all: ShareList[] }> {
  const lists = await listLists(db);
  const counts = await db.query<{ list: string; shared: number; total: number }>(
    `select list, count(*) filter (where source = 'share')::int as shared, count(*)::int as total
     from items
     where list is not null and deleted_at is null and parent_id is null and created_at > now() - interval '180 days'
     group by list`,
  );
  const by = new Map(counts.map((c) => [c.list, c]));
  const score = (slug: string) => {
    const c = by.get(slug);
    const d = DEFAULT_ORDER.indexOf(slug);
    return (c ? c.shared * 3 + c.total : 0) * 100 + (d >= 0 ? (DEFAULT_ORDER.length - d) : 0);
  };
  const all = lists
    .filter((l) => l.slug !== "poetry" && l.slug !== "stories")
    .map((l) => ({ slug: l.slug, name: l.name, icon: l.icon, count: by.get(l.slug)?.total ?? 0 }))
    .sort((a, b) => score(b.slug) - score(a.slug));
  const top = all.slice(0, SHARE_CHIPS);
  if (guess) {
    const g = all.find((l) => l.slug === guess);
    if (g) return { top: [g, ...top.filter((l) => l.slug !== guess)].slice(0, SHARE_CHIPS), all };
  }
  return { top, all };
}
