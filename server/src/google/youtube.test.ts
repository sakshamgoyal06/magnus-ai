import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { createItem, getItem } from "../domain/items.js";
import { Google } from "./google.js";
import { makeMoodMix, pullPlaylist, tidyAfterStatus, youtubeStatus } from "./youtube.js";

const KEY = randomBytes(32).toString("hex");
const TOKEN = "test-token-that-is-long-enough-123";
let db: ScopedDb;
let calls: { url: string; method: string; body: string }[];
let replies: [string, unknown][];
const fakeFetch = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  calls.push({ url: String(url), method, body: String(init?.body ?? "") });
  const hit = replies.find(([k]) => `${method} ${url}`.includes(k));
  const body = hit ? hit[1] : {};
  return new Response(JSON.stringify(body), { status: (body as { _status?: number })._status ?? 200 });
}) as typeof fetch;
const g = () => new Google(db, { clientId: "cid", clientSecret: "s", publicUrl: "https://x.example", tokenKey: KEY, timeZone: "Asia/Kolkata" }, fakeFetch, db.root);

async function connect(scopes = "https://www.googleapis.com/auth/youtube") {
  const state = new URL(await g().authUrl(["youtube"])).searchParams.get("state")!;
  replies.unshift(["oauth2.googleapis.com/token", {
    access_token: "at", refresh_token: "rt", expires_in: 3600,
    id_token: `x.${Buffer.from(JSON.stringify({ sub: "g-1", email: "me@example.com", email_verified: true })).toString("base64url")}.y`,
    scope: `openid https://www.googleapis.com/auth/userinfo.email ${scopes}`,
  }]);
  await g().callback("code", state);
}

beforeEach(async () => { db = await createTestDb(); calls = []; replies = []; });
afterEach(async () => { await db.close(); });

describe("youtube", () => {
  it("brings in videos added to the LifeOS playlist inside YouTube, once", async () => {
    await connect();
    await g().setResource("playlist.songs", "PLsongs");
    const known = await createItem(db, { type: "list_item", list: "songs", title: "Known", source: "app" });
    await db.query(`update items set youtube_video_id = 'aaaaaaaaaaa' where id = $1`, [known.id]);
    replies.push(["GET https://www.googleapis.com/youtube/v3/playlistItems", { items: [
      { id: "e1", snippet: { title: "Known", resourceId: { videoId: "aaaaaaaaaaa" } } },
      { id: "e2", snippet: { title: "Tum Se Hi", videoOwnerChannelTitle: "Mohit Chauhan - Topic", resourceId: { videoId: "bbbbbbbbbbb" }, thumbnails: { medium: { url: "https://i.ytimg.com/b.jpg" } } } },
      { id: "e3", snippet: { title: "Private video", resourceId: { videoId: "ccccccccccc" } } },
    ] }]);
    const got = await pullPlaylist(db, g(), "songs");
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ title: "Tum Se Hi", person: "Mohit Chauhan", list: "songs", pillar: "joy", source: "import",
      youtube_video_id: "bbbbbbbbbbb", youtube_playlist_item_id: "e2", cover_url: "https://i.ytimg.com/b.jpg" });
    expect(await pullPlaylist(db, g(), "songs")).toHaveLength(0);
    expect(await pullPlaylist(db, g(), "watch")).toHaveLength(0);
  });

  it("makes a private mood playlist from Songs, looking up songs with no video", async () => {
    await connect();
    const a = await createItem(db, { type: "list_item", list: "songs", title: "Kun Faya Kun", fit: { tags: ["sufi"] }, source: "app" });
    await db.query(`update items set youtube_video_id = 'kkkkkkkkkkk' where id = $1`, [a.id]);
    await createItem(db, { type: "list_item", list: "songs", title: "Iktara", fit: { tags: ["acoustic"] }, source: "app" });
    replies.push(["POST https://www.googleapis.com/youtube/v3/playlists", { id: "PLmix" }]);
    replies.push(["GET https://www.googleapis.com/youtube/v3/search", { items: [{ id: { videoId: "iiiiiiiiiii" }, snippet: { title: "Iktara" } }] }]);
    replies.push(["POST https://www.googleapis.com/youtube/v3/playlistItems", { id: "pi" }]);
    const mix = await makeMoodMix(db, g(), { mood: "calm", minutes: 12 }, "2026-12-03");
    expect(mix).toMatchObject({ playlistId: "PLmix", title: "LifeOS · Calm · 3 Dec", musicUrl: "https://music.youtube.com/playlist?list=PLmix", missed: [] });
    expect(mix.items.map((i) => i.youtube_video_id).sort()).toEqual(["iiiiiiiiiii", "kkkkkkkkkkk"]);
    const created = JSON.parse(calls.find((c) => c.method === "POST" && c.url.includes("/playlists"))!.body);
    expect(created.status.privacyStatus).toBe("private");
    expect(calls.filter((c) => c.method === "POST" && c.url.includes("playlistItems"))).toHaveLength(2);
  });

  it("takes a watched item off the Watch playlist, keeps songs, and reports playlist links", async () => {
    await connect();
    await g().setResource("playlist.watch", "PLwatch");
    expect(await youtubeStatus(g())).toEqual({ connected: true, playlists: {
      watch: { id: "PLwatch", url: "https://www.youtube.com/playlist?list=PLwatch", musicUrl: "https://music.youtube.com/playlist?list=PLwatch" }, songs: null,
    } });
    const w = await createItem(db, { type: "list_item", list: "watch", title: "Past Lives", status: "done", source: "app" });
    await db.query(`update items set youtube_playlist_item_id = 'pw' where id = $1`, [w.id]);
    const after = await tidyAfterStatus(db, g(), (await getItem(db, w.id))!);
    expect(after.youtube_playlist_item_id).toBeNull();
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
    const s = await createItem(db, { type: "list_item", list: "songs", title: "Song", status: "done", source: "app" });
    await db.query(`update items set youtube_playlist_item_id = 'ps' where id = $1`, [s.id]);
    expect((await tidyAfterStatus(db, g(), (await getItem(db, s.id))!)).youtube_playlist_item_id).toBe("ps");
  });

  it("answers /v1/joy/picks and /v1/youtube over HTTP", async () => {
    await createItem(db, { type: "list_item", list: "watch", title: "Old sitcom", fit: { minutes: 25, tags: ["comfort"] }, source: "app" });
    await createItem(db, { type: "list_item", list: "watch", title: "Horror night", fit: { minutes: 25, tags: ["horror"] }, source: "app" });
    await createItem(db, { type: "list_item", list: "songs", title: "Iktara", source: "app" });
    const app = createApp({ db: db.root, brain: { async process() { return { invalid: 0, reply: null, actions: [] }; } },
      journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null,
      ownerToken: TOKEN, timeZone: "Asia/Kolkata", now: () => new Date("2026-12-03T15:00:00Z"), google: null });
    const server: Server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
      const post = (p: string, json: unknown) => fetch(base + p, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(json) });
      const r = await post("/joy/picks", { minutesFree: 30, mood: "low" });
      const body = await r.json() as any;
      expect(r.status).toBe(200);
      expect(body.context).toMatchObject({ mood: "low", partOfDay: "evening", energy: "medium", mode: null });
      expect(body.picks.map((p: any) => p.item.title)).toEqual(["Old sitcom", "Iktara"]);
      expect(body.picks[1]).toMatchObject({ app: "ytmusic", playUrl: "https://music.youtube.com/search?q=Iktara" });
      const st = await fetch(base + "/youtube", { headers: { authorization: `Bearer ${TOKEN}` } });
      expect(await st.json()).toEqual({ connected: false, playlists: { watch: null, songs: null } });
      expect((await post("/youtube/mix", { mood: "calm" })).status).toBe(409);
    } finally { server.close(); }
  });
});
