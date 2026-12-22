import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { createItem } from "../domain/items.js";
import { open, parseKey, seal } from "./crypto.js";
import { emailFromIdToken, Google, GoogleError } from "./google.js";

const KEY = randomBytes(32).toString("hex");
const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ sub: "g-" + email, email, email_verified: true })).toString("base64url")}.y`;

let db: ScopedDb;
let calls: { url: string; body: string }[];
let replies: Record<string, unknown>;
const fakeFetch = (async (url: string, init?: RequestInit) => {
  calls.push({ url: String(url), body: String(init?.body ?? "") });
  const key = Object.keys(replies).find((k) => String(url).includes(k));
  const body = key ? replies[key] : {};
  return new Response(JSON.stringify(body), { status: (body as { _status?: number })._status ?? 200 });
}) as typeof fetch;
const g = () => new Google(db, { clientId: "cid", clientSecret: "secret", publicUrl: "https://lifeos.example.app/", tokenKey: KEY, timeZone: "Asia/Kolkata" }, fakeFetch, db.root);

beforeEach(async () => { db = await createTestDb(); calls = []; replies = {}; });
afterEach(async () => { await db.close(); });

describe("google", () => {
  it("seals tokens and refuses a wrong key", () => {
    const k = parseKey(KEY);
    const s = seal(k, "refresh-123");
    expect(s).not.toContain("refresh-123");
    expect(open(k, s)).toBe("refresh-123");
    expect(() => open(parseKey(randomBytes(32).toString("hex")), s)).toThrow();
    expect(() => parseKey("short")).toThrow(/32 bytes/);
  });

  it("connects with a one-time state, stores the token sealed, and adds an event", async () => {
    const url = new URL(await g().authUrl(["calendar"]));
    expect(url.searchParams.get("redirect_uri")).toBe("https://lifeos.example.app/google/callback");
    expect(url.searchParams.get("scope")).toContain("calendar.events");
    expect(url.searchParams.get("scope")).not.toContain("gmail");
    const state = url.searchParams.get("state")!;

    replies["oauth2.googleapis.com/token"] = {
      access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, id_token: idToken("me@example.com"),
      scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.app.created",
    };
    expect(await g().callback("code-1", state)).toEqual({ email: "me@example.com" });
    await expect(g().callback("code-1", state)).rejects.toThrow(/expired/);

    const [row] = await db.query<{ refresh_token_enc: string }>(`select refresh_token_enc from google_account`);
    expect(row.refresh_token_enc).not.toContain("rt-1");
    const st = await g().status();
    expect(st).toMatchObject({ connected: true, email: "me@example.com", features: { calendar: true, gmail: false } });

    replies["calendar/v3"] = { id: "ev1", htmlLink: "https://calendar.google.com/ev1" };
    const item = await createItem(db, { type: "event", title: "Dinner with Aman", eventStart: "2026-12-05T20:00:00+05:30", source: "app" });
    const ev = await g().addToCalendar(item);
    expect(ev).toEqual({ id: "ev1", link: "https://calendar.google.com/ev1" });
    const sent = JSON.parse(calls.at(-1)!.body);
    expect(sent.summary).toBe("Dinner with Aman");
    expect(sent.start.timeZone).toBe("Asia/Kolkata");

    await expect(g().accessToken("gmail")).rejects.toBeInstanceOf(GoogleError);

    await g().disconnect();
    expect(calls.some((c) => c.url.includes("revoke"))).toBe(true);
    expect((await g().status()).connected).toBe(false);
  });

  it("keeps the connection when Google ends the sign-in, asks for a reconnect, and a reconnect clears it", async () => {
    const connect = async () => {
      const state = new URL(await g().authUrl(["gmail"])).searchParams.get("state")!;
      replies["oauth2.googleapis.com/token"] = {
        access_token: "at-1", refresh_token: "rt-1", expires_in: 0, id_token: idToken("me@example.com"),
        scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose",
      };
      await g().callback("code", state);
    };
    await connect();
    await db.query(`update google_account set access_expires_at = now() - interval '1 minute'`);
    replies["oauth2.googleapis.com/token"] = { error: "invalid_grant", _status: 400 };
    await expect(g().accessToken("gmail")).rejects.toThrow(/Reconnect Google/);
    const st = await g().status();
    expect(st).toMatchObject({ connected: false, needsReconnect: true, email: "me@example.com", features: { gmail: false } });
    expect(await db.query(`select 1 from google_account`)).toHaveLength(1);
    await expect(g().accessToken("gmail")).rejects.toThrow(/Reconnect Google/);
    await connect();
    expect(await g().status()).toMatchObject({ connected: true, needsReconnect: false, features: { gmail: true } });
  });

  it("reads the email from the id token", () => {
    expect(emailFromIdToken(idToken("a@b.c"))).toBe("a@b.c");
    expect(emailFromIdToken("garbage")).toBeNull();
  });
});

describe("youtube and gmail", () => {
  async function connected(scope: string) {
    const url = new URL(await g().authUrl(["calendar", "youtube", "gmail"]));
    replies["oauth2.googleapis.com/token"] = { access_token: "at", refresh_token: "rt", expires_in: 3600, scope, id_token: idToken("me@example.com") };
    await g().callback("c", url.searchParams.get("state")!);
  }

  it("makes the playlist once and finds a video by link or search", async () => {
    await connected("https://www.googleapis.com/auth/youtube");
    replies["youtube/v3/playlists"] = { id: "PL1" };
    replies["youtube/v3/playlistItems"] = { id: "PI1" };
    replies["youtube/v3/search"] = { items: [{ id: { videoId: "abcdefghijk" }, snippet: { title: "Kun Faya Kun" } }] };
    expect(await g().findVideo({ title: "x", url: "https://youtu.be/ZYXWVUTSRQP", list: "watch", person: null })).toEqual({ id: "ZYXWVUTSRQP", title: "x" });
    expect(await g().findVideo({ title: "Kun Faya Kun", url: null, list: "songs", person: null })).toEqual({ id: "abcdefghijk", title: "Kun Faya Kun" });
    expect(calls.at(-1)!.url).toContain("videoCategoryId=10");
    expect(await g().addToPlaylist("songs", "abcdefghijk")).toBe("PI1");
    expect(await g().addToPlaylist("songs", "abcdefghijk")).toBe("PI1");
    expect(calls.filter((c) => c.url.includes("youtube/v3/playlists")).length).toBe(1);
    expect(JSON.parse(calls.find((c) => c.url.includes("youtube/v3/playlists"))!.body).status.privacyStatus).toBe("private");
  });

  it("reads a mail's text and saves drafts without any send scope", async () => {
    await connected("https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose");
    const b64 = (s: string) => Buffer.from(s).toString("base64url");
    replies["messages/m1"] = {
      id: "m1", internalDate: "1764669600000",
      payload: { headers: [{ name: "From", value: "alerts@hdfcbank.net" }, { name: "Subject", value: "Alert" }],
        parts: [{ mimeType: "text/html", body: { data: b64("<p>Rs.450 debited&nbsp;to <b>Swiggy</b></p>") } }] },
    };
    const m = await g().readMail("m1");
    expect(m).toMatchObject({ from: "alerts@hdfcbank.net", subject: "Alert", text: "Rs.450 debited to Swiggy" });

    replies["users/me/drafts"] = { id: "d1", message: { id: "msg1" } };
    const d = await g().createDraft({ to: "a@b.c", subject: "पापा", body: "Kal milte hain" });
    expect(d.link).toContain("msg1");
    const raw = Buffer.from(JSON.parse(calls.at(-1)!.body).message.raw, "base64url").toString("utf8");
    expect(raw).toContain("To: a@b.c");
    expect(raw).not.toMatch(/send/i);
    const authUrl = new URL(await g().authUrl(["gmail"]));
    expect(authUrl.searchParams.get("scope")).not.toContain("gmail.send");
  });
});
