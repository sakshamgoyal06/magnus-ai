import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Did } from "../ai/journal.js";
import type { BrainAction, BrainInput } from "../ai/brain.js";
import { cleanPlan } from "../ai/path.js";
import { createApp } from "../app.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { applyCounts, countables, sure, takeBack } from "../domain/counting.js";
import { logsFromHealth, without } from "../domain/goalResults.js";
import { pathView } from "../domain/path.js";
import { builtInPlan } from "../domain/pathBuiltIn.js";

const TOKEN = "test-token-that-is-long-enough-123";
const TZ = "Asia/Kolkata";
let db: ScopedDb, server: Server, base: string, now: Date;
let actions: BrainAction[] = [];
let seen: BrainInput | null = null;
let n = 0;
const key = () => `key-number-${++n}`;

async function call(path: string, json?: unknown, method = json === undefined ? "GET" : "POST", features = "organize journal counts goals") {
  const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "x-lifeos-features": features };
  const res = await fetch(base + path, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: res.status, body: await res.json() as any };
}
const at = (day: string, hm = "08:00") => { now = new Date(`${day}T${hm}:00+05:30`); };
beforeEach(async () => {
  db = await createTestDb();
  actions = []; seen = null;
  at("2027-01-04");
  const app = createApp({
    db: db.root, brain: { async process(i: BrainInput) { seen = i; return { invalid: 0, reply: "Kept.", actions }; } } as never,
    journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN, timeZone: TZ, now: () => now,
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

const POEMS = { id: "poems", kind: "count", label: "Poems finished", unit: "poems", list: "poetry" };
const write = { title: "Write one line", minutes: 10, times: 3 };
const lock = async (over: Record<string, unknown> = {}) => (await call("/v1/paths", {
  lockKey: key(), goal: { pillar: "joy", title: "Write 3 poems", due: "2027-06-30" }, days: ["mon", "tue", "wed", "thu", "fri"], minutes: 10, at: "19:00", small: "Read one old line",
  tracks: [POEMS],
  milestones: [{ title: "First poem finished", sessions: 3, steps: [write], measure: { track: "poems", at: 1 } }, { title: "Two poems finished", sessions: 4, measure: { track: "poems", at: 2 } }, { title: "Write 3 poems", sessions: 4, measure: { track: "poems", at: 3 } }],
  ...over,
})).body;
const ROUNDS = { id: "rounds", kind: "best", label: "Rounds without stopping", unit: "rounds" };
const lockRun = (over: Record<string, unknown> = {}) => lock({
  goal: { pillar: "health", title: "Run one full loop", due: "2027-06-30" }, tracks: [ROUNDS, { id: "kg", kind: "latest", label: "Weight", unit: "kg", health: "weight", from: 80 }], byWorkout: true, small: null,
  milestones: [
    { title: "Half a loop", sessions: 5, steps: [{ title: "Run, then walk", minutes: 30, times: 5 }], measure: { track: "rounds", at: 0.5 } },
    { title: "Five kilos lighter", sessions: 0, side: true, measure: { track: "kg", at: 75 } },
    { title: "Run one full loop", sessions: 10, measure: { track: "rounds", at: 1 } },
  ], ...over,
});
const itemOf = async (id: string) => (await db.query<any>(`select * from items where id = $1`, [id]))[0];

describe("a goal that ends in finished things", () => {
  it("keeps each line in the poem being written, counts the poem when it's finished, and moves the milestone", async () => {
    const p = await lock(), id = p.goal.id;
    const k = key();
    let v = (await call(`/v1/paths/${id}/log`, { key: k, note: "raat ki khidki khuli thi", tick: "step", had: 0 })).body;
    v = (await call(`/v1/paths/${id}/log`, { key: k, note: "raat ki khidki khuli thi", tick: "step", had: 0 })).body; // sent twice
    expect(v.today.did).toHaveLength(1);
    expect(v.working).toHaveLength(1);
    v = (await call(`/v1/paths/${id}/log`, { key: key(), note: "chai thandi ho gayi" })).body;
    expect(v.today.did).toHaveLength(1);
    expect(v.working[0]).toMatchObject({ title: "raat ki khidki khuli thi", notes: "raat ki khidki khuli thi\nchai thandi ho gayi", status: "doing" });
    expect(v.history[0]).toMatchObject({ day: "2027-01-04", state: "step", did: ["Write one line"] });
    expect(v.history[0].logs).toHaveLength(2);
    expect(v.milestones[0]).toMatchObject({ line: "0 of 1 poems", reached_on: null });

    const r = (await call(`/v1/paths/${id}/results`, { key: key(), itemId: v.working[0].id, title: "Khidki", text: "raat ki khidki khuli thi\nchai thandi ho gayi\ntum nahi aaye", tick: true })).body;
    v = r.path;
    expect(r.item).toMatchObject({ status: "done", list: "poetry", title: "Khidki", goal_id: id, original_text: "raat ki khidki khuli thi" });
    expect(v.results).toHaveLength(1);
    expect(v.milestones[0]).toMatchObject({ reached_on: "2027-01-04", auto: true });
    expect(v.currentId).toBe(v.milestones[1].id);
    // The same practice carries on without planning anything.
    expect(v).toMatchObject({ state: "step", step: { title: "Write one line", go: 1, times: 4 } });
    expect((await call("/v1/goals")).body.find?.((g: any) => g.id === id) ?? (await db.query<any>(`select * from goals where id = $1`, [id]))[0]).toMatchObject({ current: 1, target: 3, unit: "poems" });
    expect(await db.query(`select 1 from items where type = 'moment' and deleted_at is null`)).toHaveLength(1);

    // Edited later, like any item; still counted.
    await call(`/v1/items/${r.item.id}`, { notes: "nayi aakhri line" }, "PATCH");
    expect((await call(`/v1/paths/${id}`)).body.results[0].notes).toBe("nayi aakhri line");
    // Opened again: the count, the milestone and its moment go back.
    await call(`/v1/items/${r.item.id}/status`, { action: "reopen" });
    v = (await call(`/v1/paths/${id}`)).body;
    expect(v.milestones[0].reached_on).toBeNull();
    expect(await db.query(`select 1 from items where type = 'moment' and deleted_at is null`)).toHaveLength(0);
  });

  it("never calls the goal done by itself: the last number asks, not yet is an answer, yes closes it", async () => {
    const p = await lock(), id = p.goal.id;
    let v: any;
    for (const t of ["One", "Two", "Three"]) v = (await call(`/v1/paths/${id}/results`, { key: key(), title: t, text: `${t} is a poem` })).body.path;
    expect(v).toMatchObject({ status: "locked", state: "check", currentId: v.milestones[2].id });
    v = (await call(`/v1/paths/${id}/reopen`, { milestoneId: v.currentId })).body;
    expect(v.state).toBe("step");
    const r = (await call(`/v1/paths/${id}/reached`, { milestoneId: v.currentId })).body;
    expect(r).toMatchObject({ finished: true, path: { status: "done" } });
    expect(r.path.results).toHaveLength(3);
  });

  it("goes on with the step while the number isn't there yet", async () => {
    const p = await lock(), id = p.goal.id;
    for (let i = 0; i < 3; i++) await call(`/v1/paths/${id}/tick`, { kind: "step" });
    const v = (await call(`/v1/paths/${id}`)).body;
    expect(v).toMatchObject({ state: "step", step: { title: "Write one line", go: 4, times: 8 } });
  });

  it("takes a log back with its line, edits it in place, and leaves words changed by hand alone", async () => {
    const p = await lock(), id = p.goal.id;
    await call(`/v1/paths/${id}/log`, { key: key(), note: "first" });
    let v = (await call(`/v1/paths/${id}/log`, { key: key(), note: "second" })).body;
    const [a, b] = v.history[0].logs;
    v = (await call(`/v1/paths/${id}/log/${a.id}`, { note: "first, better" }, "PATCH")).body;
    expect(v.working[0].notes).toBe("first, better\nsecond");
    v = (await call(`/v1/paths/${id}/log/${b.id}`, undefined, "DELETE")).body;
    expect(v.working[0].notes).toBe("first, better");
    v = (await call(`/v1/paths/${id}/log/${a.id}`, undefined, "DELETE")).body;
    expect(v.working).toHaveLength(0);
    expect((await call(`/v1/paths/${id}/log/${a.id}`, undefined, "DELETE")).status).toBe(409);
    expect(without("a\nb\na", "a")).toBe("a\nb");
    expect(without("changed", "a")).toBe("changed");
  });

  it("books come off the Read list by pages or in one go, and one can be left out of the count", async () => {
    const [b1] = await db.query<any>(`insert into items (type, list, title, status, progress) values ('list_item', 'read', 'Long book', 'active', '{"current": 180, "total": 200, "unit": "pages"}') returning id`);
    const [b2] = await db.query<any>(`insert into items (type, list, title, status) values ('list_item', 'read', 'Short book', 'active') returning id`);
    const p = await lock({
      goal: { pillar: "wisdom", title: "Read 3 books", due: "2027-12-31" }, tracks: [{ id: "read", kind: "count", label: "Books finished", unit: "books", list: "read" }],
      milestones: [{ title: "First book", sessions: 5, steps: [{ title: "Read 20 pages", minutes: 20, times: 5 }], measure: { track: "read", at: 1 } }, { title: "Read 3 books", sessions: 20, measure: { track: "read", at: 3 } }],
    }), id = p.goal.id;
    expect(p.waiting.map((w: any) => w.title).sort()).toEqual(["Long book", "Short book"]);
    let v = (await call(`/v1/paths/${id}/log`, { key: key(), itemId: b1.id, amount: 20, tick: "step", had: 0 })).body;
    expect(v.results.map((x: any) => x.title)).toEqual(["Long book"]);
    expect(v.milestones[0].reached_on).toBe("2027-01-04");
    const log = v.history[0].logs[0];
    expect(log).toMatchObject({ amount: 20, item_title: "Long book" });
    v = (await call(`/v1/paths/${id}/log/${log.id}`, undefined, "DELETE")).body;
    expect(v.results).toHaveLength(0);
    expect(await itemOf(b1.id)).toMatchObject({ status: "doing", progress: { current: 180 } });
    expect(v.milestones[0].reached_on).toBeNull();
    // Finished from the Read list itself.
    await call(`/v1/items/${b2.id}/status`, { action: "done" });
    now = new Date(Date.now()); // finished after the goal was made
    v = (await call(`/v1/paths/${id}`)).body;
    expect(v.results.map((x: any) => x.title)).toEqual(["Short book"]);
    v = (await call(`/v1/paths/${id}/results/${b2.id}`, { count: false }, "PUT")).body;
    expect(v.results).toHaveLength(0);
    v = (await call(`/v1/paths/${id}/results/${b2.id}`, { count: true }, "PUT")).body;
    expect(v.results).toHaveLength(1);
  });
});

describe("a goal that ends in a yes, measured on the way", () => {
  it("moves on the best run, keeps a side milestone out of the way, and a day done late counts for its day", async () => {
    const p = await lockRun(), id = p.goal.id;
    expect(p.milestones[1]).toMatchObject({ side: true, line: "now 80, 75 kg to reach", due: p.milestones[2].due });
    let v = (await call(`/v1/paths/${id}/log`, { key: key(), amount: 0.25, trackId: "rounds", tick: "step", had: 0 })).body;
    expect(v.milestones[0].line).toBe("best so far 0.25, 0.5 rounds to reach");
    at("2027-01-06");
    v = (await call(`/v1/paths/${id}/log`, { key: key(), amount: 0.6, trackId: "rounds", note: "felt light", day: "2027-01-05", tick: "step", had: 0 })).body;
    expect(v.history.find((d: any) => d.day === "2027-01-05")).toMatchObject({ state: "step", logs: [{ amount: 0.6, note: "felt light" }] });
    expect(v.milestones[0].reached_on).toBe("2027-01-06");
    expect(v.currentId).toBe(v.milestones[2].id);
    // The side one can be called true by hand at any time.
    v = (await call(`/v1/paths/${id}/reached`, { milestoneId: v.milestones[1].id })).body;
    expect(v).toMatchObject({ finished: false, path: { currentId: v.path.milestones[2].id } });
    expect(v.path.milestones[1].reached_on).toBe("2027-01-06");
  });

  it("takes weigh-ins and workouts from the health app once, and one removed stays removed", async () => {
    const p = await lockRun(), id = p.goal.id;
    at("2027-01-05");
    const s = { version: 1, today: "2027-01-05", body: { weights: [{ date: "2026-12-01", weightKg: 84 }, { date: "2027-01-05", weightKg: 74.8 }] }, days: [{ date: "2027-01-04", workouts: [{ title: "Easy run", durationMin: 31 }] }, { date: "2027-01-05", activities: [{ label: "Walk", durationMin: 4 }] }] };
    const ctx = { tz: TZ, now };
    await logsFromHealth(db, s, ctx); await logsFromHealth(db, s, ctx);
    let v = (await pathView(db, id, ctx))!;
    expect(v.tracks.find((t) => t.id === "kg")!.value).toBe(74.8);
    expect(v.milestones[1]!.reached_on).toBe("2027-01-05");
    const monday = v.history.find((d) => d.day === "2027-01-04")!;
    expect(monday).toMatchObject({ state: "step", logs: [{ source: "health", note: "Easy run, 31 min" }] });
    expect(v.totals.steps).toBe(1);
    await call(`/v1/paths/${id}/log/${monday.logs[0]!.id}`, undefined, "DELETE");
    await logsFromHealth(db, s, ctx);
    v = (await pathView(db, id, ctx))!;
    expect(v.history.find((d) => d.day === "2027-01-04")!.logs).toHaveLength(0);
  });

  it("changes the milestones ahead after locking, and keeps the reached ones", async () => {
    const p = await lockRun(), id = p.goal.id;
    await call(`/v1/paths/${id}/log`, { key: key(), amount: 0.5, trackId: "rounds" });
    const v = (await call(`/v1/paths/${id}/milestones`, { milestones: [{ title: "Three quarters", sessions: 6, measure: { track: "rounds", at: 0.75 } }, { id: p.milestones[2].id, title: "The whole loop", sessions: 6, measure: { track: "nope", at: 1 } }], measure: "No stopping" }, "PUT")).body;
    expect(v.milestones.map((m: any) => m.title)).toEqual(["Half a loop", "Three quarters", "The whole loop"]);
    expect(v.milestones[2].measure).toBeNull();
    expect(v.goal.measure).toBe("No stopping");
  });

  it("a journal entry counts the number, and undoing it takes it out", async () => {
    const p = await lockRun(), ctx = { tz: TZ, now };
    const list = await countables(db, "2027-01-04", ctx, { progress: true });
    const m = list.find((c) => c.kind === "measure")!;
    expect(m.title).toBe("Rounds without stopping, for Run one full loop");
    const did: Did[] = [{ ref: m.ref, quote: "aadha round", amount: 0.5, reached: null }];
    const [c] = await applyCounts(db, sure(did, list, "aaj aadha round bhaga"), "2027-01-04", ctx);
    expect(c!.line).toBe("0.5 rounds");
    expect((await pathView(db, p.goal.id, ctx))!.milestones[0]!.reached_on).toBe("2027-01-04");
    expect((await countables(db, "2027-01-04", ctx, { progress: true })).some((x) => x.kind === "measure")).toBe(false);
    await takeBack(db, c!, ctx);
    expect((await pathView(db, p.goal.id, ctx))!.milestones[0]!.reached_on).toBeNull();
  });
});

describe("saying it to Magnus", () => {
  const say = (text: string, features?: string) => call("/v1/captures", { clientId: `client-${++n}-abcdefgh`, kind: "text", text }, "POST", features);
  it("logs the line, ticks the step, shows a card, and Undo puts everything back", async () => {
    const p = await lock(), id = p.goal.id;
    actions = [{ tool: "log_goal", input: { goal_id: id, note: "ek purani galli", track: null, amount: null, item_id: null, did_step: true, finished: null, day: null } }];
    const r = (await say("today's line: ek purani galli")).body;
    expect(seen!.goals).toBe(true);
    expect(seen!.context!.goals.find((g) => g.id === id)!.path).toContain("numbers: Poems finished: 0 of 3 poems");
    expect(r.cards[0]).toMatchObject({ kind: "goal", goalId: id, ticked: true, note: "ek purani galli", piece: { title: "ek purani galli" }, milestone: "First poem finished", line: "0 of 1 poems", reached: [] });
    let v = (await call(`/v1/paths/${id}`)).body;
    expect(v.today.did).toHaveLength(1);
    // A second line the same day keeps the day's one tick.
    actions = [{ tool: "log_goal", input: { goal_id: id, note: "aur ek", track: null, amount: null, item_id: null, did_step: true, finished: null, day: null } }];
    const second = (await say("one more: aur ek")).body;
    expect(second.cards[0].ticked).toBe(false);
    await call(`/v1/captures/${second.captureId}/undo`, {});
    v = (await call(`/v1/paths/${id}`)).body;
    expect(v.today.did).toHaveLength(1);
    expect(v.working[0].notes).toBe("ek purani galli");
    await call(`/v1/captures/${r.captureId}/undo`, {});
    v = (await call(`/v1/paths/${id}`)).body;
    expect(v.today.did).toHaveLength(0);
    expect(v.working).toHaveLength(0);
  });
  it("finishes the poem being written, says which milestone it reached, and ignores made-up goals and older apps", async () => {
    const p = await lock(), id = p.goal.id;
    await call(`/v1/paths/${id}/log`, { key: key(), note: "a line" });
    actions = [{ tool: "log_goal", input: { goal_id: id, note: null, track: null, amount: null, item_id: null, did_step: true, finished: { title: "Galli", text: null }, day: null } }];
    expect((await say("finished the poem, call it Galli", "organize journal")).body.cards).toEqual([]);
    expect(seen!.goals).toBe(false);
    const r = (await say("finished the poem now, call it Galli")).body;
    expect(r.cards[0]).toMatchObject({ finished: true, piece: { title: "Galli" }, reached: ["First poem finished"], milestone: "Two poems finished" });
    actions = [{ tool: "log_goal", input: { ...(actions[0] as any).input, goal_id: "00000000-0000-4000-8000-000000000000" } }];
    expect((await say("and another one")).body.cards).toEqual([]);
  });
});

describe("goals from before", () => {
  it("lists them with the days they keep, and the built-in plan measures what can be counted", async () => {
    const done = await call("/v1/year/finish", { finishKey: "finish-key-9", year: 2027, word: "Make", lookBack: {}, closeGoals: [], goals: [{ pillar: "joy", title: "Write 12 poems", milestones: ["Notebook bought"], habit: { action: "Write one line", every: "week", on: ["mon", "wed"] }, minimum: "", failSafe: null }] });
    const goal = done.body.goals[0];
    const s = (await call("/v1/paths/setup")).body.goals;
    expect(s).toMatchObject([{ goal: { id: goal.id, title: "Write 12 poems" }, action: "Write one line", days: ["mon", "wed"] }]);
    const d = (await call("/v1/paths/draft", { goal: { id: goal.id, pillar: "joy", title: "Write 12 poems", due: "2027-12-31" }, days: s[0].days, minutes: 15 })).body;
    expect(d.tracks).toMatchObject([{ kind: "count", list: "poetry", unit: "poems" }]);
    expect(d.milestones.map((m: any) => [m.title, m.measure?.at])).toEqual([["First poem finished", 1], ["4 poems finished", 4], ["8 poems finished", 8], ["Write 12 poems", 12]]);
    expect(d.milestones[0].steps.at(-1).title).toBe("Write one line");
    await lock({ goal: { id: goal.id, pillar: "joy", title: "Write 12 poems", due: "2027-12-31" }, tracks: d.tracks, milestones: d.milestones });
    expect((await call("/v1/paths/setup")).body.goals).toEqual([]);
  });
  it("exercise goals climb to the whole thing, and Magnus's own plan is held to the lists there are", () => {
    const run = builtInPlan({ title: "Run one full loop", action: "Run what I can" }, { sessions: 60, minutes: 30 }, "health");
    expect(run).toMatchObject({ byWorkout: true, tracks: [] });
    expect(run.milestones.at(-1)!.title).toBe("Run one full loop");
    const m = (title: string, measure = "", at = 0, alongside = false) => ({ title, proof: "", sessions: 4, steps: [{ title: "Do it", minutes: 10, times: 4 }], measure, at, alongside });
    const p = cleanPlan({
      done_means: "Standing in Paris.", by_workout: false, small: "Read one page", obstacles: [],
      tracks: [{ key: "saved", kind: "total", label: "Money saved", unit: "₹", list: "", weight: false }, { key: "x", kind: "count", label: "Things", unit: "things", list: "made-up", weight: false }],
      milestones: [m("Money saved", "saved", 200000, true), m("Dates fixed"), m("Tickets booked", "x", 1), m("Travel to Europe", "", 0, true)],
    }, 30, ["travel"])!;
    expect(p.milestones.map((x) => [x.title, x.side, x.measure])).toEqual([["Dates fixed", false, null], ["Money saved", true, { track: "saved", at: 200000 }], ["Tickets booked", false, null], ["Travel to Europe", false, null]]);
    expect(p.tracks).toHaveLength(1);
    expect(p.doneMeans).toBe("Standing in Paris");
  });
});
