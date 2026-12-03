import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { createItem } from "../domain/items.js";
import { open, parseKey, seal } from "./crypto.js";
import { emailFromIdToken, Google, GoogleError } from "./google.js";

const KEY = randomBytes(32).toString("hex");
const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.y`;

let db: Db;
let calls: { url: string; body: string }[];
let replies: Record<string, unknown>;
const fakeFetch = (async (url: string, init?: RequestInit) => {
  calls.push({ url: String(url), body: String(init?.body ?? "") });
  const key = Object.keys(replies).find((k) => String(url).includes(k));
  const body = key ? replies[key] : {};
  return new Response(JSON.stringify(body), { status: (body as { _status?: number })._status ?? 200 });
}) as typeof fetch;
const g = () => new Google(db, { clientId: "cid", clientSecret: "secret", publicUrl: "https://lifeos.example.app/", tokenKey: KEY, timeZone: "Asia/Kolkata" }, fakeFetch);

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
      scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.events",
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

  it("reads the email from the id token", () => {
    expect(emailFromIdToken(idToken("a@b.c"))).toBe("a@b.c");
    expect(emailFromIdToken("garbage")).toBeNull();
  });
});
