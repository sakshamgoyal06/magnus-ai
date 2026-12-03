import type { Item, ModeKind } from "./types.js";

/**
 * "Something for the tank": up to 3 Watch / Songs picks that fit the free time, the mood, the energy,
 * the life mode and the time of day. Plain rules, no AI call, so it is instant and free.
 */

export const MOODS = ["low", "calm", "happy", "focused", "energetic", "tired"] as const;
export type Mood = (typeof MOODS)[number];
export type JoyList = "watch" | "songs";
export type PartOfDay = "morning" | "afternoon" | "evening" | "night";

export interface JoyContext {
  minutesFree: number | null;
  mood: Mood | null;
  energy: "low" | "medium" | "high";
  mode: ModeKind | null;
  company: "alone" | "with_people" | null;
  partOfDay: PartOfDay;
  lists: JoyList[];
  skip: string[];
}

export interface JoyPick {
  item: Item;
  minutes: number;
  why: string;
  playUrl: string;
  app: "youtube" | "ytmusic";
  score: number;
}

/** Tags (from the item's fit.tags, title or notes) that suit each mood, and ones to keep away from. */
export const MOOD_TAGS: Record<Mood, { like: string[]; avoid: string[] }> = {
  low: { like: ["comfort", "feel-good", "feel good", "uplifting", "funny", "comedy", "sitcom", "happy", "calm"], avoid: ["sad", "dark", "horror", "thriller", "intense", "crime", "war"] },
  calm: { like: ["calm", "chill", "lofi", "lo-fi", "acoustic", "slow", "peaceful", "instrumental", "ghazal", "sufi", "nature"], avoid: ["horror", "metal", "intense", "workout"] },
  happy: { like: ["happy", "dance", "party", "upbeat", "funny", "comedy", "feel-good", "feel good", "bollywood", "romcom"], avoid: ["sad", "dark", "horror"] },
  focused: { like: ["focus", "instrumental", "lofi", "lo-fi", "study", "documentary", "learning", "talk", "podcast", "lecture", "classical"], avoid: ["party", "dance"] },
  energetic: { like: ["workout", "gym", "upbeat", "dance", "rock", "energetic", "party", "hype", "rap", "punjabi", "action"], avoid: ["sleep", "slow", "sad"] },
  tired: { like: ["calm", "chill", "sleep", "slow", "light", "short", "acoustic", "comfort", "sitcom", "lofi"], avoid: ["intense", "horror", "thriller", "long", "documentary", "workout"] },
};

/** What a life mode means for joy when no mood was picked. */
const MODE_MOOD: Partial<Record<ModeKind, Mood>> = { low_mood: "low", sick: "tired", mvd: "tired" };

const SONG_MINUTES = 4;
export function joyMinutes(item: Item): number {
  if (item.fit?.minutes) return item.fit.minutes;
  if (item.list === "songs") return SONG_MINUTES;
  const words = textOf(item);
  if (/\b(movie|film)\b/.test(words)) return 120;
  if (/\b(series|season|episode|show)\b/.test(words) || item.progress?.unit === "episode") return 45;
  return 30;
}

function textOf(item: Item): string {
  return [...(item.fit?.tags ?? []), item.title, item.notes ?? ""].join(" ").toLowerCase();
}

/** Link that opens the YouTube app (Watch) or the YouTube Music app (Songs). */
export function playLink(item: Pick<Item, "list" | "title" | "person" | "url" | "youtube_video_id">): { playUrl: string; app: "youtube" | "ytmusic" } {
  const music = item.list === "songs";
  const app = music ? "ytmusic" : "youtube";
  const host = music ? "https://music.youtube.com" : "https://www.youtube.com";
  if (item.youtube_video_id) return { playUrl: `${host}/watch?v=${item.youtube_video_id}`, app };
  if (item.url && /youtu\.?be/.test(item.url)) return { playUrl: item.url, app };
  const q = encodeURIComponent([item.title, item.person].filter(Boolean).join(" "));
  return { playUrl: music ? `${host}/search?q=${q}` : `${host}/results?search_query=${q}`, app };
}

export function partOfDay(at: Date, tz: string): PartOfDay {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false }).format(at)) % 24;
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

/** Tags that keep showing up on things rated "loved", most common first. */
export function lovedTags(history: Item[]): string[] {
  const n = new Map<string, number>();
  for (const i of history) {
    if (i.rating !== "loved") continue;
    for (const t of i.fit?.tags ?? []) n.set(t.toLowerCase(), (n.get(t.toLowerCase()) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t);
}

function score(item: Item, ctx: JoyContext, mood: Mood | null, loved: string[], ageDays: number) {
  let s = 0;
  const why: string[] = [];
  const minutes = joyMinutes(item);
  const words = textOf(item);
  const has = (t: string) => words.includes(t);

  if (item.status === "doing") { s += 15; why.push("you're partway through"); }
  if (item.status === "done" && item.rating === "loved") { s += 8; why.push("one you loved"); }

  if (mood) {
    const like = MOOD_TAGS[mood].like.find(has);
    if (like) { s += 20; why.push(`${like} suits feeling ${mood}`); }
    if (MOOD_TAGS[mood].avoid.some(has)) s -= 40;
  }
  const lovedHit = loved.filter(has).length;
  if (lovedHit) { s += Math.min(9, lovedHit * 3); why.push("like things you loved"); }

  const energy = item.fit?.energy;
  if (ctx.energy === "low" && energy === "high") s -= 20;
  if (ctx.energy === "low" && energy === "low") s += 5;
  if (ctx.energy === "high" && energy === "high") s += 5;

  if (ctx.minutesFree != null && item.list === "watch") {
    if (minutes >= ctx.minutesFree * 0.5) { s += 10; why.push(`fits your ${ctx.minutesFree} min`); }
  }
  if (ctx.mode === "crunch" && item.list === "watch" && minutes > 30) s -= 15;
  if (ctx.partOfDay === "night" && item.list === "watch" && minutes > 60) s -= 10;
  if (ctx.partOfDay === "night" && item.list === "songs" && MOOD_TAGS.energetic.like.some(has)) s -= 10;
  if (ctx.partOfDay === "morning" && item.list === "songs") s += 5;

  const w = item.fit?.with?.toLowerCase();
  if (ctx.company === "with_people") {
    if (w && w !== "alone" && w !== "solo") { s += 10; why.push(`one for watching with ${item.fit!.with}`); }
    else if (w === "alone" || w === "solo") s -= 10;
  }
  if (ctx.company === "alone" && w && w !== "alone" && w !== "solo") s -= 5;

  if (item.youtube_video_id || item.url) s += 3;
  s += Math.min(5, Math.floor(ageDays / 30));
  return { s, why, minutes };
}

/**
 * Up to 3 picks, best first. Paused, dropped, someday and skipped items never show; Songs rated
 * "loved" come back as replays. Watch items longer than the free time are left out. When both
 * lists are asked for, the three picks include at least one of each if there is one to give.
 */
export function joyPicks(items: Item[], ctx: JoyContext, now: Date = new Date()): JoyPick[] {
  const mood = ctx.mood ?? (ctx.mode ? MODE_MOOD[ctx.mode] ?? null : null);
  const loved = lovedTags(items);
  const open = items.filter((i) =>
    !i.deleted_at && !i.parent_id && !i.someday && i.list && (ctx.lists as string[]).includes(i.list) && !ctx.skip.includes(i.id) &&
    (i.status === "active" || i.status === "doing" || (i.list === "songs" && i.status === "done" && i.rating === "loved")));

  const ranked = open
    .map((i) => ({ i, ...score(i, ctx, mood, loved, Math.max(0, (now.getTime() - Date.parse(i.created_at)) / 86_400_000)) }))
    .filter((r) => r.i.list !== "watch" || ctx.minutesFree == null || r.minutes <= ctx.minutesFree)
    .filter((r) => r.s > -20)
    .sort((a, b) => b.s - a.s || a.i.created_at.localeCompare(b.i.created_at));

  const top = ranked.slice(0, 3);
  for (const list of ctx.lists) {
    if (top.length === 3 && !top.some((r) => r.i.list === list)) {
      const other = ranked.find((r) => r.i.list === list);
      if (other) top[2] = other;
    }
  }
  return top.map((r) => ({
    item: r.i,
    minutes: r.i.list === "watch" && ctx.minutesFree != null ? Math.min(r.minutes, ctx.minutesFree) : r.minutes,
    why: r.why.slice(0, 2).join(", ") || (r.i.list === "songs" ? "been waiting on your Songs list" : "been on your Watch list a while"),
    score: r.s,
    ...playLink(r.i),
  }));
}

/** Songs for a mood playlist, best fit first. Loved songs count, nothing paused or dropped. */
export function songsForMood(items: Item[], mood: Mood, count: number): Item[] {
  const loved = lovedTags(items);
  const songs = items.filter((i) => !i.deleted_at && i.list === "songs" && !i.parent_id &&
    (i.status === "active" || i.status === "doing" || (i.status === "done" && i.rating !== "not_for_me")));
  return songs
    .map((i) => {
      const words = textOf(i);
      const has = (t: string) => words.includes(t);
      let s = MOOD_TAGS[mood].like.some(has) ? 20 : 0;
      if (MOOD_TAGS[mood].avoid.some(has)) s -= 30;
      if (i.rating === "loved") s += 8;
      s += Math.min(9, loved.filter(has).length * 3);
      return { i, s };
    })
    .filter((r) => r.s > -10)
    .sort((a, b) => b.s - a.s || b.i.created_at.localeCompare(a.i.created_at))
    .slice(0, count)
    .map((r) => r.i);
}
