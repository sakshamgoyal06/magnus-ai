import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, type AppDeps } from "../app.js";
import { OWNER_ID, scopedDb, type Db } from "../db/db.js";
import { createRootTestDb } from "../db/testDb.js";
import { Google } from "../google/google.js";
import { runAllJobs } from "../jobs.js";
import { checkLimit, LIMITS, LimitError } from "../domain/usage.js";

const KEY = randomBytes(32).toString("hex");
const idToken = (sub: string, email: string) =>
  `x.${Buffer.from(JSON.stringify({ sub, email, email_verified: true, name: email.split("@")[0] })).toString("base64url")}.y`;

let root: Db;
let server: Server;
let base: string;
let nextToken: { sub: string; email: string };
const fakeFetch = (async (url: string) => {
  if (String(url).includes("oauth2.googleapis.com/token")) {
    return new Response(JSON.stringify({
      access_token: "at", refresh_token: "rt", expires_in: 3600,
      scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile",
      id_token: idToken(nextToken.sub, nextToken.email),
    }));
  }
  return new Response("{}");
}) as typeof fetch;

async function start(extra: Partial<AppDeps> = {}) {
  const google = new Google(root, { clientId: "cid", clientSecret: "s", publicUrl: "http://lifeos.test", tokenKey: KEY, timeZone: "Asia/Kolkata" }, fakeFetch, root);
  const app = createApp({
    db: root, google,
    brain: { async process(i) {
      return { invalid: 0, reply: null, actions: [{ tool: "save_item", input: {
        type: "todo", title: i.text, list: null, original_text: i.text, pillar: null, due_date: null, remind_at: null, event_start: null,
        event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null, url: null, fit: null, progress: null,
      } }] };
    } },
    journaler: { async structure() { return { structured: null, invalid: true }; } },
    transcriber: null, ownerToken: "owner-token-that-is-long-enough-1", ownerEmail: "owner@example.com", signup: "open",
    timeZone: "Asia/Kolkata", ...extra,
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The whole sign-in: start → Google → callback → app redirect → exchange. */
async function signIn(sub: string, email: string, invite?: string): Promise<{ token?: string; error?: string; user?: any }> {
  nextToken = { sub, email };
  const startRes = await fetch(`${base}/auth/google/start?app=${encodeURIComponent("lifeos://auth")}${invite ? `&invite=${invite}` : ""}`, { redirect: "manual" });
  const googleUrl = new URL(startRes.headers.get("location")!);
  expect(googleUrl.host).toBe("accounts.google.com");
  expect(googleUrl.searchParams.get("scope")).not.toContain("gmail");
  const cb = await fetch(`${base}/google/callback?code=c1&state=${googleUrl.searchParams.get("state")}`, { redirect: "manual" });
  const back = new URL(cb.headers.get("location")!.replace("lifeos://", "http://app/"));
  if (back.searchParams.get("error")) return { error: back.searchParams.get("error")! };
  const ex = await fetch(`${base}/auth/exchange`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: back.searchParams.get("code"), device: "test" }),
  });
  return ex.json() as Promise<{ token: string; user: any }>;
}

const api = (token: string) => async (path: string, init: RequestInit & { json?: unknown } = {}) => {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (init.json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${base}/v1${path}`, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  const text = await res.text();
  return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};

beforeEach(async () => { root = await createRootTestDb(); });
afterEach(async () => { server?.close(); await root.close(); });

describe("accounts", () => {
  it("signs in with Google, claims the owner account by email, and signs out", async () => {
    await start();
    const owner = await signIn("g-owner", "Owner@Example.com");
    expect(owner.user.id).toBe(OWNER_ID);
    expect(owner.user.role).toBe("admin");
    const a = await signIn("g-a", "a@example.com");
    expect(a.user.id).not.toBe(OWNER_ID);
    expect(a.user.role).toBe("user");
    const asA = api(a.token!);
    expect((await asA("/me")).body.user.email).toBe("a@example.com");
    expect((await asA("/me", { method: "PATCH", json: { name: "Aman", timeZone: "Europe/London", onboarded: true } })).body.user)
      .toMatchObject({ name: "Aman", timeZone: "Europe/London", onboarded: true });
    // Signing in again finds the same account.
    expect((await signIn("g-a", "a@example.com")).user.id).toBe(a.user.id);
    await asA("/auth/signout", { method: "POST", json: {} });
    expect((await asA("/me")).status).toBe(401);
    // The old owner token still reaches the owner account during the switch.
    expect((await api("owner-token-that-is-long-enough-1")("/me")).body.user.id).toBe(OWNER_ID);
  });

  it("needs an invite when sign-ups are invite-only, and uses it up", async () => {
    await start({ signup: "invite" });
    expect((await signIn("g-x", "x@example.com")).error).toBe("invite_required");
    const owner = await signIn("g-owner", "owner@example.com");
    const { code } = (await api(owner.token!)("/admin/invites", { method: "POST", json: { uses: 1 } })).body;
    expect((await signIn("g-x", "x@example.com", code)).token).toBeTruthy();
    expect((await signIn("g-y", "y@example.com", code)).error).toBe("invite_required");
  });

  it("keeps every user's data to themselves, on every route", async () => {
    await start();
    const a = api((await signIn("g-a", "a@example.com")).token!);
    const b = api((await signIn("g-b", "b@example.com")).token!);

    const SECRET = "Aarav's secret plan";
    const item = (await a("/items", { method: "POST", json: { type: "todo", title: SECRET } })).body;
    const goal = (await a("/goals", { method: "POST", json: { pillar: "wealth", title: SECRET } })).body;
    const form = new FormData();
    form.append("clientId", "shared-client-id-1"); form.append("kind", "text"); form.append("text", SECRET);
    expect((await a("/captures", { method: "POST", body: form })).status).toBe(200);
    // The same client id from another user is a separate capture, not a clash.
    const formB = new FormData();
    formB.append("clientId", "shared-client-id-1"); formB.append("kind", "text"); formB.append("text", "b's own note");
    expect((await b("/captures", { method: "POST", body: formB })).status).toBe(200);

    const snapshot = async () => JSON.stringify(await root.query(
      `select title, status, deleted_at, notes from items where user_id <> $1 and title = $2 order by id`, [OWNER_ID, SECRET],
    ));
    const before = await snapshot();

    // Call every route that takes an id, as B, with A's ids.
    const src = readFileSync(new URL("../app.ts", import.meta.url), "utf8") + readFileSync(new URL("../routes/youtube.ts", import.meta.url), "utf8");
    const routes = [...src.matchAll(/r\.(get|post|patch|delete)\(\s*[`"]([^`"]*:id[^`"]*)[`"]/g)].map((m) => [m[1], m[2]] as const);
    expect(routes.length).toBeGreaterThan(15);
    for (const [method, path] of routes) {
      for (const id of [item.id, goal.id]) {
        const res = await b(path.replace(":id", id), { method: method.toUpperCase(), json: method === "get" || method === "delete" ? undefined : {} });
        expect(res.text, `${method} ${path}`).not.toContain(SECRET);
      }
    }
    // Lists and searches never show A's rows either.
    for (const p of ["/items", "/items?list=watch", "/goals", "/today", "/week", "/journal/entries", "/journal/threads", "/spends", "/me/export"]) {
      const res = await b(p);
      expect(res.text, p).not.toContain(SECRET);
    }
    expect(await snapshot()).toBe(before);
    expect((await a(`/items/${item.id}`)).body.item.title).toBe(SECRET);

    // And inside Postgres: B's role sees no A rows and can't write rows as A.
    const [bRow] = await root.query<{ id: string }>(`select id from users where email = 'b@example.com'`);
    const asB = scopedDb(root, bRow.id);
    expect(await asB.query(`select * from items where title = $1`, [SECRET])).toHaveLength(0);
    expect(await asB.query(`select * from captures`)).toHaveLength(1);
    const [aRow] = await root.query<{ id: string }>(`select id from users where email = 'a@example.com'`);
    await expect(asB.query(`insert into items (type, title, source, user_id) values ('todo', 'x', 'app', $1)`, [aRow.id])).rejects.toThrow(/row-level security/);
    await expect(asB.query(`select * from sessions`)).rejects.toThrow(/permission denied/);
  });

  it("exports and deletes an account with everything in it", async () => {
    await start();
    const s = await signIn("g-a", "a@example.com");
    const a = api(s.token!);
    await a("/items", { method: "POST", json: { type: "todo", title: "call bank" } });
    const exp = await a("/me/export");
    expect(exp.body.items[0].title).toBe("call bank");
    expect((await a("/me/delete", { method: "POST", json: { confirm: "nope" } })).status).toBe(400);
    expect((await a("/me/delete", { method: "POST", json: { confirm: "delete my account" } })).status).toBe(200);
    expect(await root.query(`select * from items where title = 'call bank'`)).toHaveLength(0);
    expect(await root.query(`select * from users where id = $1`, [s.user.id])).toHaveLength(0);
    expect((await a("/me")).status).toBe(401);
  });

  it("lets an admin turn a user off, and blocks non-admins from admin routes", async () => {
    await start();
    const owner = api((await signIn("g-owner", "owner@example.com")).token!);
    const s = await signIn("g-a", "a@example.com");
    expect((await api(s.token!)("/admin/users")).status).toBe(403);
    const users = (await owner("/admin/users")).body.users;
    expect(users.map((u: any) => u.email).sort()).toEqual(["a@example.com", "owner@example.com"]);
    await owner(`/admin/users/${s.user.id}/disable`, { method: "POST", json: {} });
    expect((await api(s.token!)("/me")).status).toBe(401);
    expect((await signIn("g-a", "a@example.com")).error).toBe("disabled");
  });

  it("stops at the daily limit and at the global budget", async () => {
    await root.query(`insert into users (id, email) values ('00000000-0000-4000-8000-0000000000aa', 'l@example.com')`);
    const db = scopedDb(root, "00000000-0000-4000-8000-0000000000aa");
    for (let i = 0; i < LIMITS.drafts; i++) await db.query(`insert into ai_usage (day, kind, model) values ('2026-12-03', 'draft', 'claude-haiku')`);
    await expect(checkLimit(db, "drafts", null, async () => 0)).rejects.toBeInstanceOf(LimitError);
    await checkLimit(db, "captures", null, async () => 0);
    await expect(checkLimit(db, "captures", 5, async () => 6)).rejects.toThrow(/paused AI/);
  });

  it("runs background jobs once per user per day", async () => {
    await root.query(`insert into users (id, email, time_zone) values ('00000000-0000-4000-8000-0000000000bb', 'j@example.com', 'America/New_York')`);
    const deps = { journaler: { async structure() { return { structured: null, invalid: true }; } }, google: null, mail: null };
    await runAllJobs(root, deps, new Date("2026-12-03T12:00:00Z"));
    await runAllJobs(root, deps, new Date("2026-12-03T12:10:00Z"));
    const runs = await root.query<{ user_id: string; run_on: string }>(`select user_id, run_on from job_runs where job = 'resume_triggers' order by user_id`);
    expect(runs).toEqual([
      { user_id: OWNER_ID, run_on: "2026-12-03" },
      { user_id: "00000000-0000-4000-8000-0000000000bb", run_on: "2026-12-03" },
    ]);
  });
});
