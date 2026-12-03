import type { Db } from "../db/db.js";
import { createItem, listItems } from "../domain/items.js";
import { MOODS, songsForMood, type Mood } from "../domain/joy.js";
import { LIST_PILLAR, type Item } from "../domain/types.js";
import { GoogleError, type Google } from "./google.js";

/**
 * YouTube and YouTube Music beyond single items: playlist links, bringing in what was added inside
 * YouTube, and mood playlists. YouTube can't read Watch Later, so LifeOS keeps its own playlists.
 */

export const playlistLinks = (id: string) => ({
  id, url: `https://www.youtube.com/playlist?list=${id}`, musicUrl: `https://music.youtube.com/playlist?list=${id}`,
});

export async function youtubeStatus(g: Google | null) {
  if (!g) return { connected: false, playlists: { watch: null, songs: null } };
  const st = await g.status();
  const link = async (list: "watch" | "songs") => {
    const id = await g.resource(`playlist.${list}`);
    return id ? playlistLinks(id) : null;
  };
  return { connected: st.features.youtube, playlists: { watch: await link("watch"), songs: await link("songs") } };
}

interface PlaylistEntry {
  id: string;
  snippet: { title: string; videoOwnerChannelTitle?: string; resourceId: { videoId: string }; thumbnails?: Record<string, { url: string }> };
}

async function playlistEntries(g: Google, playlistId: string, max = 200): Promise<PlaylistEntry[]> {
  const out: PlaylistEntry[] = [];
  let pageToken: string | undefined;
  do {
    const p = new URLSearchParams({ part: "snippet", playlistId, maxResults: "50" });
    if (pageToken) p.set("pageToken", pageToken);
    const r = await g.api<{ items?: PlaylistEntry[]; nextPageToken?: string }>("youtube", `https://www.googleapis.com/youtube/v3/playlistItems?${p}`);
    out.push(...(r.items ?? []));
    pageToken = r.nextPageToken;
  } while (pageToken && out.length < max);
  return out;
}

/** Strips " - Topic" and "VEVO" so a song's artist reads like a person. */
const artist = (channel?: string) => channel?.replace(/\s*-\s*Topic$/i, "").replace(/VEVO$/i, "").trim() || null;

/**
 * Videos added to the LifeOS Watch / Songs playlist inside YouTube (or YT Music) become list items.
 * Anything LifeOS already knows (same playlist entry or same video) is skipped.
 */
export async function pullPlaylist(db: Db, g: Google, list: "watch" | "songs"): Promise<Item[]> {
  const playlistId = await g.resource(`playlist.${list}`);
  if (!playlistId) return [];
  let entries: PlaylistEntry[];
  try {
    entries = await playlistEntries(g, playlistId);
  } catch (e) {
    // Deleted in YouTube: forget it, a new one is made on the next add.
    if (e instanceof GoogleError && /\(404\)/.test(e.message)) { await g.setResource(`playlist.${list}`, null); return []; }
    throw e;
  }
  const known = await db.query<{ youtube_video_id: string | null; youtube_playlist_item_id: string | null }>(
    `select youtube_video_id, youtube_playlist_item_id from items where list = $1 and deleted_at is null
       and (youtube_video_id is not null or youtube_playlist_item_id is not null)`, [list],
  );
  const videos = new Set(known.map((k) => k.youtube_video_id));
  const entryIds = new Set(known.map((k) => k.youtube_playlist_item_id));
  const imported: Item[] = [];
  for (const e of entries) {
    const videoId = e.snippet.resourceId?.videoId;
    if (!videoId || entryIds.has(e.id) || videos.has(videoId)) continue;
    // Private or deleted videos come back with these titles and nothing useful.
    if (/^(Private|Deleted) video$/.test(e.snippet.title)) continue;
    videos.add(videoId);
    const thumbs = e.snippet.thumbnails ?? {};
    const item = await createItem(db, {
      type: "list_item", list, title: e.snippet.title, pillar: LIST_PILLAR[list],
      person: list === "songs" ? artist(e.snippet.videoOwnerChannelTitle) : null,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      coverUrl: (thumbs.medium ?? thumbs.high ?? thumbs.default)?.url ?? null,
      source: "import", sourceDetail: "youtube",
    });
    const [row] = await db.query<Item>(
      `update items set youtube_video_id = $2, youtube_playlist_item_id = $3 where id = $1 returning *`, [item.id, videoId, e.id],
    );
    imported.push(row);
  }
  return imported;
}

const MOOD_TITLE: Record<Mood, string> = {
  low: "Lift", calm: "Calm", happy: "Happy", focused: "Focus", energetic: "Energy", tired: "Wind down",
};

/**
 * A new private playlist of Songs that suit a mood, e.g. "LifeOS · Calm · 3 Dec". Songs without a
 * known video are looked up once (each lookup costs YouTube quota, so at most 20 songs).
 */
export async function makeMoodMix(
  db: Db, g: Google, b: { mood: Mood; minutes?: number; title?: string }, today: string,
): Promise<{ playlistId: string; title: string; url: string; musicUrl: string; items: Item[]; missed: string[] }> {
  if (!MOODS.includes(b.mood)) throw new GoogleError("Unknown mood", 400);
  const count = Math.max(3, Math.min(20, Math.round((b.minutes ?? 40) / 4)));
  const all = await listItems(db, { list: "songs", limit: 2000 });
  const songs = songsForMood(all, b.mood, count);
  if (!songs.length) throw new GoogleError("Your Songs list is empty. Add a few songs first.", 404);

  const day = new Date(`${today}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const title = b.title?.trim() || `LifeOS · ${MOOD_TITLE[b.mood]} · ${day}`;
  const pl = await g.api<{ id: string }>("youtube", "https://www.googleapis.com/youtube/v3/playlists?part=snippet,status", {
    method: "POST",
    body: JSON.stringify({ snippet: { title, description: "Made by LifeOS from your Songs list" }, status: { privacyStatus: "private" } }),
  });

  const items: Item[] = [];
  const missed: string[] = [];
  for (const s of songs) {
    let videoId = s.youtube_video_id;
    if (!videoId) {
      const v = await g.findVideo(s);
      if (!v) { missed.push(s.title); continue; }
      videoId = v.id;
      await db.query(`update items set youtube_video_id = $2 where id = $1`, [s.id, videoId]);
    }
    await g.api("youtube", "https://www.googleapis.com/youtube/v3/playlistItems?part=snippet", {
      method: "POST", body: JSON.stringify({ snippet: { playlistId: pl.id, resourceId: { kind: "youtube#video", videoId } } }),
    });
    items.push({ ...s, youtube_video_id: videoId });
  }
  return { ...playlistLinks(pl.id), playlistId: pl.id, title, items, missed };
}

/**
 * Watched (done) or dropped Watch items come off the LifeOS Watch playlist so it stays a to-watch list.
 * Songs stay: a song you've heard is still one you may want to play. Never fails the status change.
 */
export async function tidyAfterStatus(db: Db, g: Google | null, item: Item): Promise<Item> {
  if (!g || item.list !== "watch" || !item.youtube_playlist_item_id) return item;
  if (item.status !== "done" && item.status !== "dropped") return item;
  try {
    await g.removeFromPlaylist(item.youtube_playlist_item_id);
    const [row] = await db.query<Item>(`update items set youtube_playlist_item_id = null where id = $1 returning *`, [item.id]);
    return row ?? item;
  } catch (e) {
    console.error("youtube tidy failed", e);
    return item;
  }
}
