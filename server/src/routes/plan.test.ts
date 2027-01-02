import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../app.js";
import { readSaid, type PlanSayer, type PlanSayInput } from "../ai/planSay.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { asksForPlan, ringFromPlan } from "../domain/planner.js";

const TOKEN = "test-token-that-is-long-enough-123";
let db: ScopedDb;
let server: Server;
let base: string;
let clock: Date;
let heard: PlanSayInput | null;
let answer: Awaited<ReturnType<PlanSayer["read"]>>["out"];
let brainCalls: number;
let warmed: number;
async function call(method: string, path: string, json?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: res.status, body: await res.json() as any };
}
const TODAY = "2026-12-23", TOMORROW = "2026-12-24", SAT = "2026-12-26";
const ist = (day: string, t: string) => new Date(`${day}T${t}:00+05:30`).toISOString();
beforeEach(async () => {
  db = await createTestDb();
  clock = new Date(ist(TODAY, "08:00"));
  heard = null; answer = null; brainCalls = 0; warmed = 0;
  const app = createApp({
    db: db.root, brain: { async process() { brainCalls++; return { invalid: 0, reply: null, actions: [] }; } } as never,
    planSayer: { async read(i) { heard = i; return { out: answer, model: "claude-haiku-4-5", usage: { input: 1, output: 1 } }; } },
    embedder: { async embed(texts) { return texts.map(() => new Float32Array([1])); }, warm() { warmed++; } },
    journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN,
    timeZone: "Asia/Kolkata", now: () => clock,
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

const todo = async (title: string, o: object = {}) => {
  const r = await call("POST", "/v1/items", { type: "todo", title, ...o });
  expect(r.status).toBeLessThan(300);
  return (r.body.item ?? r.body).id as string;
};
const row = (v: any, title: string) => v.rows.find((r: any) => r.title === title);
const change = (day: string, ...changes: object[]) => call("POST", `/v1/plan/${day}/change`, { changes });

it("lays tomorrow out around the calendar, and a move stays put", async () => {
  const a = await todo("Write the essay", { dueDate: TOMORROW });
  await todo("Call the bank", { dueDate: TOMORROW });
  const calendar = [{ title: "Dentist", start: ist(TOMORROW, "11:00"), end: ist(TOMORROW, "12:00") }, { title: "Holiday", start: ist(TOMORROW, "00:00"), end: null, allDay: true }];
  const v = (await call("POST", `/v1/plan/${TOMORROW}`, { calendar })).body;
  expect(v).toMatchObject({ label: "tomorrow", locked: false, level: "easy", count: { total: 2, done: 0 } });
  expect(row(v, "Dentist")).toMatchObject({ from: "11:00", to: "12:00", kind: "event" });
  expect(row(v, "Holiday")).toBeUndefined();
  const was = row(v, "Call the bank").from;
  const c = (await call("POST", `/v1/plan/${TOMORROW}/change`, { calendar, changes: [{ op: "move", key: `item:${a}`, at: "07:45" }] })).body;
  expect(row(c.view, "Write the essay")).toMatchObject({ from: "07:45", pinned: true });
  expect(row(c.view, "Call the bank").from).toBe(was);
  expect(c.did).toBe("Write the essay at 07:45.");
  const back = (await call("POST", `/v1/plan/${TOMORROW}/undo`, { calendar, undo: c.undo })).body.view;
  expect(row(back, "Write the essay").from).toBe(row(v, "Write the essay").from);
  expect(back.touched).toBe(false);
});

it("moving a thing with a reminder moves the reminder, and undo puts it back", async () => {
  const id = await todo("Take the medicine", { dueDate: TOMORROW, remindAt: ist(TOMORROW, "09:00") });
  const c = (await change(TOMORROW, { op: "move", key: `item:${id}`, at: "10:15" })).body;
  const at = async () => new Date((await db.query<{ remind_at: string }>("select remind_at from items where id = $1", [id]))[0]!.remind_at).toISOString();
  expect(await at()).toBe(ist(TOMORROW, "10:15"));
  await call("POST", `/v1/plan/${TOMORROW}/undo`, { undo: c.undo });
  expect(await at()).toBe(ist(TOMORROW, "09:00"));
  const later = await todo("File the form", { dueDate: TOMORROW });
  await db.query("update items set remind_at = $2 where id = $1", [later, ist("2026-12-30", "09:00")]);
  await change(TOMORROW, { op: "day", key: `item:${later}`, to: null });
  expect((await db.query<{ due_date: string | null; remind_at: string }>("select due_date, remind_at from items where id = $1", [later]))[0]).toMatchObject({ due_date: null, remind_at: ist("2026-12-30", "09:00") });
  const d = (await change(TOMORROW, { op: "day", key: `item:${id}`, to: "2026-12-27" })).body;
  expect(await at()).toBe(ist("2026-12-27", "09:00"));
  expect(row(d.view, "Take the medicine")).toBeUndefined();
});

it("too much for one day: one tap makes it fit, and undo brings it all back", async () => {
  for (const [t, m] of [["Essay", 240], ["Garage", 240], ["Photos", 240]] as const) {
    const id = await todo(t, { dueDate: SAT });
    await change(SAT, { op: "length", key: `item:${id}`, minutes: m });
  }
  const v = (await call("POST", `/v1/plan/${SAT}`, {})).body;
  expect(v.level).toBe("over");
  expect(v.cuts.length).toBe(1);
  expect(v.cuts[0].to > SAT).toBe(true);
  const c = (await change(SAT, { op: "fit" })).body;
  expect(c.view.level).not.toBe("over");
  expect(c.view.out).toEqual([]);
  expect((await call("POST", `/v1/plan/${SAT}/undo`, { undo: c.undo })).body.view.level).toBe("over");
});

it("a locked day is kept, then replanned from now when it runs late", async () => {
  clock = new Date(ist(SAT, "08:00"));
  const a = await todo("Essay", { dueDate: SAT });
  const b = await todo("Photos", { dueDate: SAT });
  const l = (await change(SAT, { op: "move", key: `item:${a}`, at: "09:00" }, { op: "move", key: `item:${b}`, at: "20:00" }, { op: "lock" })).body;
  expect(l.view).toMatchObject({ locked: true, late: null });
  clock = new Date(ist(SAT, "10:10"));
  const v = (await call("POST", `/v1/plan/${SAT}`, {})).body;
  expect(v.late.headline).toBe("Running 1h 10m late");
  expect(row(v, "Essay").from >= "10:10").toBe(true);
  const again = (await change(SAT, { op: "lock" })).body.view;
  expect(again).toMatchObject({ locked: true, late: null });
  clock = new Date(ist(SAT, "18:00"));
  expect((await call("POST", `/v1/plan/${SAT}`, {})).body.late.headline).toMatch(/still open/);
});

it("routines: left out for a day, shorter for a day, and they ring when the locked plan says", async () => {
  const r = (await call("POST", "/v1/routines", { title: "Gym", part: "morning", at: "07:00", minutes: 60 })).body.routine;
  const key = `routine:${r.id}`;
  const v = (await call("POST", `/v1/plan/${TOMORROW}`, {})).body;
  expect(row(v, "Gym")).toMatchObject({ from: "07:00", kind: "routine" });
  const s = (await change(TOMORROW, { op: "length", key, minutes: 30 })).body.view;
  expect(row(s, "Gym").minutes).toBe(30);
  expect((await call("GET", "/v1/rhythm")).body.routines[0].minutes).toBe(60);
  const off = (await change(TOMORROW, { op: "day", key, to: null })).body;
  expect(row(off.view, "Gym")).toBeUndefined();
  expect(off.did).toBe("Gym is off tomorrow.");
  const on = (await call("POST", `/v1/plan/${TOMORROW}/undo`, { undo: off.undo })).body.view;
  expect(row(on, "Gym").minutes).toBe(30);

  await change(TOMORROW, { op: "move", key, at: "08:15" }, { op: "lock" });
  await db.query("update items set remind_at = $2 where id = $1", [r.item_id, ist(TOMORROW, "07:00")]);
  await db.query("update comebacks set next_at = $2 where item_id = $1 and kind = 'recurring'", [r.item_id, ist(TOMORROW, "07:00")]);
  await ringFromPlan(db, TOMORROW, { tz: "Asia/Kolkata", now: new Date(ist(TOMORROW, "04:05")) });
  const [i] = await db.query<{ remind_at: string }>("select remind_at from items where id = $1", [r.item_id]);
  expect(new Date(i!.remind_at).toISOString()).toBe(ist(TOMORROW, "08:15"));
  expect((await call("GET", "/v1/rhythm")).body.routines[0].time).toBe("07:00");

  // No room that day: its ring is left alone.
  await db.query("update items set remind_at = $2 where id = $1", [r.item_id, ist(TOMORROW, "07:00")]);
  await db.query("update day_log set plan = $2::jsonb where day = $1", [TOMORROW, JSON.stringify({ v: 1, slots: [{ key, from: -1, minutes: 30, pinned: false }] })]);
  await ringFromPlan(db, TOMORROW, { tz: "Asia/Kolkata", now: new Date(ist(TOMORROW, "04:05")) });
  expect(new Date((await db.query<{ remind_at: string }>("select remind_at from items where id = $1", [r.item_id]))[0]!.remind_at).toISOString()).toBe(ist(TOMORROW, "07:00"));

  // Left out the night before: today's ring stays, tomorrow's doesn't come.
  const ring = async () => new Date((await db.query<{ remind_at: string }>("select remind_at from items where id = $1", [r.item_id]))[0]!.remind_at).toISOString();
  const today = ist(TODAY, "21:00");
  await db.query("update items set remind_at = $2 where id = $1", [r.item_id, today]);
  await change(TOMORROW, { op: "day", key, to: null });
  expect(await ring()).toBe(today);
  await db.query("update items set remind_at = $2 where id = $1", [r.item_id, ist(TOMORROW, "07:00")]);
  await ringFromPlan(db, TOMORROW, { tz: "Asia/Kolkata", now: new Date(ist(TOMORROW, "04:05")) });
  expect((await ring()) > ist("2026-12-25", "00:00")).toBe(true);
});

it("says it instead: words become changes, a misread is dropped", async () => {
  await todo("Gym", { dueDate: TOMORROW });
  const ref = 1;
  answer = { changes: [{ op: "move", ref, at: "08:00" }, { op: "new", title: "Mummy ko phone", at: "19:00", minutes: 10 }], note: null };
  const r = (await call("POST", `/v1/plan/${TOMORROW}/say`, { text: "gym at 8, mummy ko phone at 7" })).body;
  expect(heard!.things[0]).toMatchObject({ ref: 1, title: "Gym" });
  expect(row(r.view, "Gym").from).toBe("08:00");
  expect(row(r.view, "Mummy ko phone")).toMatchObject({ from: "19:00", minutes: 10 });
  expect(row((await call("POST", `/v1/plan/${TOMORROW}/undo`, { undo: r.undo })).body.view, "Mummy ko phone")).toBeUndefined();
  answer = { changes: [{ op: "day", ref, to: "2020-01-01" }], note: null };
  const bad = (await call("POST", `/v1/plan/${TOMORROW}/say`, { text: "???" })).body;
  expect(bad.undo).toBeNull();
  expect(bad.note).toMatch(/didn't catch/);
  expect(readSaid({ changes: [{ op: "move", ref: 9, at: "08:00" }, { op: "move", ref: 1, at: "8pm" }, { op: "length", ref: 1, minutes: 2 }], note: null }, [1])!.changes).toEqual([]);
  const long = readSaid({ changes: [{ op: "day", ref: 1, to: "2027-02-30" }, { op: "lock" }], note: "x".repeat(900) }, [1])!;
  expect(long.changes).toEqual([{ op: "lock" }]);
  expect(long.note!.length).toBe(300);
});

it("an old undo doesn't write over anything changed since", async () => {
  const a = await todo("Essay", { dueDate: TOMORROW });
  const undo = async (u: unknown) => call("POST", `/v1/plan/${TOMORROW}/undo`, { undo: u });
  const old = (await change(TOMORROW, { op: "move", key: `item:${a}`, at: "08:00" })).body;
  const newer = (await change(TOMORROW, { op: "move", key: `item:${a}`, at: "18:00" }, { op: "lock" })).body;
  const no = await undo(old.undo);
  expect(no.status).toBe(409);
  expect(no.body.error).toMatch(/changed since/);
  expect(row((await call("POST", `/v1/plan/${TOMORROW}`, {})).body, "Essay")).toMatchObject({ from: "18:00" });
  expect((await undo(newer.undo)).body.view.locked).toBe(false);
  // The thing itself was given another day elsewhere.
  const gone = (await change(TOMORROW, { op: "day", key: `item:${a}`, to: null })).body;
  await db.query("update items set due_date = '2026-12-30' where id = $1", [a]);
  expect((await undo(gone.undo)).status).toBe(409);
  // Something added from the plan and ticked off since isn't taken away.
  const made = (await change(TOMORROW, { op: "new", title: "Buy milk" })).body;
  await db.query("update items set status = 'done' where title = 'Buy milk'");
  expect((await undo(made.undo)).status).toBe(409);
});

it("a past day can't be changed and bad input is refused", async () => {
  expect((await change("2026-12-22", { op: "lock" })).status).toBe(400);
  expect((await call("POST", "/v1/plan/2026-02-31", {})).status).toBe(400);
  expect((await change(TODAY, { op: "move", key: "item:x", at: "08:00" })).status).toBe(400);
});

it("“plan my day” in chat answers with the plan, only in an app that can show it", async () => {
  await todo("Essay", { dueDate: TODAY });
  const r = (await call("POST", "/v1/captures", { clientId: "plan-0001", kind: "text", text: "Plan my day" }, { "x-lifeos-features": "plan" })).body;
  expect(r.cards[0]).toMatchObject({ kind: "plan", day: TODAY, label: "today" });
  expect(r.cards[0].rows.map((x: any) => x.title)).toContain("Essay");
  expect(brainCalls).toBe(0);
  await call("POST", "/v1/captures", { clientId: "plan-0002", kind: "text", text: "plan my day please" });
  expect(brainCalls).toBe(1);
  expect(asksForPlan("Can you plan tomorrow?")).toBe("tomorrow");
  expect(asksForPlan("plan my day for tomorrow")).toBe("tomorrow");
  for (const t of ["Talk me through my day", "plan my day around the dentist at 5", "plan the trip", "sort", null]) expect(asksForPlan(t)).toBeNull();
});

it("both ways into chat can find things by meaning", async () => {
  await call("POST", "/v1/captures", { clientId: "mean-0001", kind: "text", text: "what did I say about the garden" });
  expect(warmed).toBe(1);
  await (await fetch(`${base}/v1/captures/stream`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ clientId: "mean-0002", kind: "text", text: "and about the terrace" }) })).text();
  expect(warmed).toBe(2);
});
