import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain } from "./ai/brain.js";
import { createApp } from "./app.js";
import type { ScopedDb } from "./db/db.js";
import { createTestDb } from "./db/testDb.js";
import { assertNotHealthDatabase } from "./env.js";

const TOKEN = "test-token-that-is-long-enough-123";
let db: ScopedDb;
let server: Server;
let base: string;
const brain: Brain = {
  async process(i) {
    // "slow" messages take a moment, so a test can leave or stop mid-answer.
    if (i.text?.includes("slow")) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 400);
        i.stream?.signal?.addEventListener("abort", () => { clearTimeout(t); reject(new Error("Stopped")); });
      });
    }
    if (i.stream) { i.stream.onText("Added "); i.stream.onText("to watch."); }
    return {
      invalid: 0, reply: i.stream ? "Added to watch." : null,
      actions: [{ tool: "save_item", input: {
        type: "list_item", title: "Past Lives", list: "watch", original_text: i.text, pillar: null, due_date: null,
        remind_at: null, event_start: null, event_end: null, person: null, place: null, notes: null, group: null,
        poem_seed: null, url: null, fit: { minutes: 106, energy: "low", where: "home", with: "wife", cost: null, tags: ["drama"] }, progress: null,
      } }],
    };
  },
};

async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` };
  if (init.json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(base + path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) }, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  return { status: res.status, body: await res.json() as any };
}

beforeEach(async () => {
  db = await createTestDb();
  const app = createApp({ db: db.root, brain, journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN, timeZone: "Asia/Kolkata", now: () => new Date("2026-12-03T04:00:00Z") });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

describe("API", () => {
  it("refuses requests without the owner token", async () => {
    const res = await fetch(`${base}/v1/today`);
    expect(res.status).toBe(401);
  });

  it("refuses to run against the health app's database", () => {
    expect(() => assertNotHealthDatabase("postgres://x@db.uktsxijrewbqjcjnrfdv.supabase.co/postgres")).toThrow(/health app/);
  });

  it("live voice: 404 without SONIOX_API_KEY, a temporary key for the signed-in user with it", async () => {
    const off = await call("/v1/voice/key", { method: "POST" });
    expect(off.status).toBe(404);
    expect((await call("/v1/status")).body.liveVoice).toBe(false);

    const refs: string[] = [];
    const app = createApp({
      db: db.root, brain, journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null,
      ownerToken: TOKEN, timeZone: "Asia/Kolkata",
      voiceKey: async (ref) => { refs.push(ref); return { apiKey: "snx_temp_x", expiresAt: "2026-12-20T12:00:00Z", url: "wss://stt-rt.soniox.com/transcribe-websocket", model: "stt-rt-v6" }; },
    });
    const s2 = app.listen(0);
    try {
      const url = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
      const res = await fetch(`${url}/v1/voice/key`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } });
      expect(res.status).toBe(200);
      expect((await res.json() as { apiKey: string }).apiKey).toBe("snx_temp_x");
      expect(refs).toHaveLength(1);
      const st = await fetch(`${url}/v1/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
      expect((await st.json() as { liveVoice: boolean }).liveVoice).toBe(true);
      const anon = await fetch(`${url}/v1/voice/key`, { method: "POST" });
      expect(anon.status).toBe(401);
    } finally { s2.close(); }
  });

  it("captures text via multipart and lists it on the shelf", async () => {
    const form = new FormData();
    form.append("clientId", "client-0001");
    form.append("kind", "text");
    form.append("text", "add past lives to watch");
    const cap = await call("/v1/captures", { method: "POST", body: form });
    expect(cap.status).toBe(200);
    expect(cap.body.cards[0].item.pillar).toBe("joy");
    const shelf = await call("/v1/items?list=watch");
    expect(shelf.body.items).toHaveLength(1);
    const summary = await call("/v1/lists/summary");
    expect(summary.body.lists).toEqual([{ list: "watch", want: 1, doing: 0, done_this_year: 0 }]);
  });

  it("streams a chat reply as server-sent events, then takes feedback", async () => {
    const res = await fetch(`${base}/v1/captures/stream`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ clientId: "client-stream-1", kind: "text", text: "add past lives to watch" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const raw = await res.text();
    const events = raw.split("\n\n").filter((b) => b.startsWith("event:")).map((b) => {
      const [e, d] = b.split("\n");
      return { event: e.slice(7), data: JSON.parse(d.slice(6)) };
    });
    expect(events.filter((e) => e.event === "text").map((e) => e.data.d).join("")).toBe("Added to watch.");
    const done = events.at(-1)!;
    expect(done.event).toBe("done");
    expect(done.data.reply).toBe("Added to watch.");
    expect(done.data.cards[0].item.title).toBe("Past Lives");

    const fb = await call(`/v1/captures/${done.data.captureId}/feedback`, { method: "POST", json: { rating: "up" } });
    expect(fb.body.ok).toBe(true);
    const hist = await call("/v1/captures");
    expect(hist.body.captures[0].feedback).toBe("up");
    // Feedback doesn't get in the way of Undo.
    const undo = await call(`/v1/captures/${done.data.captureId}/undo`, { method: "POST" });
    expect(undo.body.ok).toBe(true);
  });

  it("keeps answering when the app leaves mid-answer; the resend gets that answer, saved once", async () => {
    const send = (signal?: AbortSignal) => fetch(`${base}/v1/captures/stream`, {
      method: "POST", signal,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ clientId: "client-leave-1", kind: "text", text: "slow one: that film past lives, keep it for later" }),
    });
    const leave = new AbortController();
    const first = await send(leave.signal);
    expect(first.status).toBe(200);
    leave.abort(); // the phone went to the background
    await new Promise((r) => setTimeout(r, 50));
    const raw = await (await send()).text();
    expect(raw).toContain("event: done");
    const hist = await call("/v1/captures");
    expect(hist.body.captures.filter((c: any) => c.client_id === "client-leave-1")).toHaveLength(1);
    expect(hist.body.captures[0].status).toBe("processed");
    const items = await call("/v1/items?list=watch");
    expect(items.body.items.filter((x: any) => x.title === "Past Lives")).toHaveLength(1);
  });

  // The test database runs one query at a time, so a stop can't arrive while an answer holds it;
  // in production (a pool of 10) it does. This checks the route itself.
  it("the stop route answers even when nothing is being written", async () => {
    const stopped = await call("/v1/captures/stream/client-none/stop", { method: "POST" });
    expect(stopped.status).toBe(200);
    expect(stopped.body).toEqual({ ok: true, stopped: false });
  });

  it("score tap sets the day mode, and What now? returns one pick", async () => {
    const s = await call("/v1/day/score", { method: "POST", json: { tap: "low" } });
    expect(s.body.day_mode).toBe("recover");
    await call("/v1/items", { method: "POST", json: { type: "todo", title: "Call Nani", pillar: "joy", fit: { minutes: 10 } } });
    const pick = await call("/v1/what-now", { method: "POST", json: { minutesFree: 30 } });
    expect(pick.body.pick.item.title).toBe("Call Nani");
    expect(pick.body.facts.find((f: { key: string }) => f.key === "energy").value).toBe("low");
    const act = await call(`/v1/what-now/${pick.body.logId}/act`, { method: "POST", json: { action: "not_now" } });
    expect(act.body).toEqual({ ok: true });
    const prof = await call("/v1/what-now/profile");
    expect(prof.body.stats).toMatchObject({ shown: 1, skipped: 1 });
  });

  it("goals: one focus per pillar", async () => {
    const a = await call("/v1/goals", { method: "POST", json: { pillar: "wealth", title: "₹9L liquid by Dec" } });
    const b = await call("/v1/goals", { method: "POST", json: { pillar: "wealth", title: "₹12L liquid" } });
    await call(`/v1/goals/${a.body.id}/focus`, { method: "POST" });
    await call(`/v1/goals/${b.body.id}/focus`, { method: "POST" });
    const goals = await call("/v1/goals");
    const focus = goals.body.goals.filter((g: { status: string }) => g.status === "focus");
    expect(focus.map((g: { title: string }) => g.title)).toEqual(["₹12L liquid"]);
  });

  it("status changes reject impossible moves with 409", async () => {
    const item = await call("/v1/items", { method: "POST", json: { type: "todo", title: "x" } });
    const r = await call(`/v1/items/${item.body.id}/status`, { method: "POST", json: { action: "resume" } });
    expect(r.status).toBe(409);
  });

  it("modes: start, show on Today, end", async () => {
    const m = await call("/v1/modes", { method: "POST", json: { kind: "away", endsOn: "2026-12-07", place: "Goa" } });
    expect(m.status).toBe(201);
    const t = await call("/v1/today");
    expect(t.body.mode.label).toBe("Away");
    await call(`/v1/modes/${m.body.mode.id}/end`, { method: "POST" });
    expect((await call("/v1/today")).body.mode).toBeNull();
  });

  it("chat history, status, week and shutdown", async () => {
    const form = new FormData();
    form.append("clientId", "client-0002");
    form.append("kind", "text");
    form.append("text", "add past lives to watch");
    await call("/v1/captures", { method: "POST", body: form });
    const hist = await call("/v1/captures");
    expect(hist.body.captures[0].cards[0].item.title).toBe("Past Lives");

    const st = await call("/v1/status");
    expect(st.body).toMatchObject({ ok: true, items: 1, lists: 1, setupDone: false, speechToText: false });

    await call("/v1/items", { method: "POST", json: { type: "todo", title: "File GST", dueDate: "2026-12-05" } });
    await call("/v1/items", { method: "POST", json: { type: "waiting_on", title: "Deck from Aman", person: "Aman" } });
    const week = await call("/v1/week");
    expect(week.body.coming.map((i: { title: string }) => i.title)).toEqual(["File GST"]);
    expect(week.body.waiting.map((i: { title: string }) => i.title)).toEqual(["Deck from Aman"]);

    const sd = await call("/v1/day/shutdown", { method: "POST", json: { note: "aaj ka din theek tha" } });
    expect(sd.body.shutdown_note).toBe("aaj ka din theek tha");
    const ap = await call("/v1/day/approve", { method: "POST", json: {} });
    expect(ap.body.approved_at).toBeTruthy();
  });

  it("journal: one-tap mood, list, patterns and reflection", async () => {
    const mood = await call("/v1/journal/entries", { method: "POST", json: { clientId: "mood-0001", kind: "mood", mood: 2 } });
    expect(mood.status).toBe(200);
    expect(mood.body.entry.mood).toBe(2);
    const list = await call("/v1/journal/entries");
    expect(list.body.entries).toHaveLength(1);
    const p = await call("/v1/journal/patterns");
    expect(p.body.days[0].mood).toBe(2);
    expect((await call("/v1/journal/reflection")).body.reflection).toBeNull();
    const failed = await call("/v1/journal/entries", { method: "POST", json: { clientId: "text-0001", kind: "text", text: "made up" } });
    expect(failed.status).toBe(503);
    expect(failed.body.entry.original_text).toBe("made up");
  });
});
