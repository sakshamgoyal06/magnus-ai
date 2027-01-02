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

  it("hands a goal check to one request only, so the phone notifies once", async () => {
    await db.query(`insert into goal_reviews (run_on, text, review) values ('2026-12-03', 'x', '{"headline":"x"}'::jsonb)`);
    const both = await Promise.all([call("/v1/goal-reviews"), call("/v1/goal-reviews")]);
    expect(both.map((r) => r.body.unseen.length).sort()).toEqual([0, 1]);
  });

  it("refuses to run against the health app's database", () => {
    expect(() => assertNotHealthDatabase("postgres://x@db.uktsxijrewbqjcjnrfdv.supabase.co/postgres")).toThrow(/health app/);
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
    expect(done.data.reply).toBe("Added to Watch.");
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

  it("a broken phone calendar never stops a message", async () => {
    for (const [n, calendarAhead] of [{ through: "soon" }, "{nope", { through: "2026-12-10", events: [{ title: "Dentist", start: "2026-12-05T04:30:00Z" }] }].entries()) {
      const r = await fetch(`${base}/v1/captures/stream`, {
        method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ clientId: `client-ahead-${n}`, kind: "text", text: `am I free on day ${n}?`, calendarAhead }),
      });
      expect(r.status).toBe(200);
      expect(await r.text()).toContain("event: done");
    }
  });

  it("closes the day over the API, and keeps the nudge time", async () => {
    const r = await call("/v1/day/review");
    expect(r.body.closed).toBeNull();
    const c = await call("/v1/day/close", { method: "POST", json: { clientId: "close-api-1", text: "good day", mood: 1, calendar: ["Dinner"] } });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ day: r.body.facts.day, mood: 1 });
    expect((await call("/v1/day/review")).body.closed.clientId).toBe("close-api-1");
    expect((await call("/v1/day/closings")).body.closings).toHaveLength(1);
    expect((await call("/v1/day/nudge")).body).toEqual({ on: true, time: "22:00" });
    expect((await call("/v1/day/nudge", { method: "PUT", json: { on: true, time: "25:00" } })).status).toBe(400);
    expect((await call("/v1/day/nudge", { method: "PUT", json: { on: false, time: "22:30" } })).body).toEqual({ on: false, time: "22:30" });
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
    expect(t.body.mode.label).toBe("Vacation");
    await call(`/v1/modes/${m.body.mode.id}/end`, { method: "POST" });
    expect((await call("/v1/today")).body.mode).toBeNull();
  });

  it("modes: preview and plan one for later, with a choice of what stays on", async () => {
    const p = await call("/v1/modes/preview?kind=away&startsOn=2099-01-01&endsOn=2099-01-04");
    expect(p.status).toBe(200);
    expect(Array.isArray(p.body.pauses) && Array.isArray(p.body.stays)).toBe(true);
    const m = await call("/v1/modes", { method: "POST", json: { kind: "away", startsOn: "2099-01-01", endsOn: "2099-01-04", keep: p.body.pauses.map((i: { id: string }) => i.id) } });
    expect([m.status, m.body.pausedIds]).toEqual([201, []]);
    const now = await call("/v1/modes/active");
    expect([now.body.mode, now.body.next.id]).toEqual([null, m.body.mode.id]);
    expect((await call("/v1/today")).body.nextMode.starts_on).toBe("2099-01-01");
    await call(`/v1/modes/${m.body.mode.id}/end`, { method: "POST" });
    expect((await call("/v1/modes/active")).body.next).toBeNull();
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

  it("moments: saved as written, once however often it's sent, and gone once deleted", async () => {
    const m = { id: "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b", text: "Chai on the roof with Papa", pillar: "joy", at: "2026-01-02T12:00:00+05:30" };
    const first = await call("/v1/moments", { method: "POST", json: m });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ id: m.id, type: "moment", title: m.text, original_text: m.text, pillar: "joy", source: "app" });
    expect(new Date(first.body.created_at).toISOString()).toBe("2026-01-02T06:30:00.000Z");
    await call("/v1/moments", { method: "POST", json: m });
    expect((await call("/v1/items?type=moment")).body.items).toHaveLength(1);
    expect((await call("/v1/moments", { method: "POST", json: { ...m, text: "  " } })).status).toBe(400);
    const pic = await call("/v1/moments", { method: "POST", json: { id: "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6c", text: "", photo: true } });
    expect(pic.body).toMatchObject({ title: "Photo", original_text: null });
    await call(`/v1/items/${m.id}`, { method: "DELETE" });
    expect((await call("/v1/moments", { method: "POST", json: m })).status).toBe(404);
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

describe("places API", () => {
  it("saves a picked place onto an item, plans a day route offline, and deletes with restore", async () => {
    const item = await call("/v1/items", { method: "POST", json: { type: "todo", title: "Car service", dueDate: "2026-12-03" } });
    expect(item.status).toBe(201);
    const saved = await call("/v1/places", { method: "POST", json: {
      name: "Honda Indiranagar", lat: 12.978, lng: 77.64, source: "search", googlePlaceId: "g1", address: "100ft Rd", itemId: item.body.id,
    } });
    expect(saved.status).toBe(200);
    expect(saved.body.item.place_id).toBe(saved.body.place.id);

    const list = await call("/v1/places");
    expect(list.body.search).toBe(false);
    expect(list.body.places.length).toBe(1);

    // No map key in tests: search says so, the route still works on straight-line guesses.
    expect((await call("/v1/places/search?q=dentist")).status).toBe(503);
    const route = await call("/v1/places/route", { method: "POST", json: { origin: { lat: 12.97, lng: 77.59 }, mode: "two_wheeler" } });
    expect(route.status).toBe(200);
    expect(route.body.route.estimated).toBe(true);
    expect(route.body.route.stops.map((s: { title: string }) => s.title)).toEqual(["Car service"]);
    expect(route.body.route.navigateUrl).toContain("destination_place_id=g1");

    const del = await call(`/v1/places/${saved.body.place.id}`, { method: "DELETE" });
    expect(del.body.itemIds).toEqual([item.body.id]);
    const back = await call(`/v1/places/${saved.body.place.id}/restore`, { method: "POST", json: { itemIds: del.body.itemIds } });
    expect(back.status).toBe(200);
    const one = await call(`/v1/places/${saved.body.place.id}`);
    expect(one.body.items.map((i: { id: string }) => i.id)).toEqual([item.body.id]);
  });

  it("imports place reminders from the phone once", async () => {
    const body = { places: [{ name: "Home", lat: 12.9, lng: 77.6, radius: 200 }, { name: "Gym", lat: 12.95, lng: 77.62 }] };
    const a = await call("/v1/places/import", { method: "POST", json: body });
    expect(a.body.added.length).toBe(2);
    const b = await call("/v1/places/import", { method: "POST", json: body });
    expect(b.body.added.length).toBe(0);
    expect(b.body.places.length).toBe(2);
  });
});
