import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../app.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";

const TOKEN = "test-token-that-is-long-enough-123";
let db: ScopedDb;
let server: Server;
let base: string;
async function call(method: string, path: string, json?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: res.status, body: await res.json() as any };
}
beforeEach(async () => {
  db = await createTestDb();
  const app = createApp({
    db: db.root, brain: { async process() { return { invalid: 0, reply: null, actions: [] }; } } as never,
    journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN,
    timeZone: "Asia/Kolkata", now: () => new Date("2026-12-23T00:30:00Z"),
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

it("routines over the API: add, see the week, change, tick, stop, export", async () => {
  const made = await call("POST", "/v1/routines", { title: "Gym", part: "morning", timesPerWeek: 3 });
  expect(made.status).toBe(201);
  const id = made.body.routine.id;
  expect(made.body.check.days.length).toBe(7);
  expect((await call("PATCH", `/v1/routines/${id}`, { days: ["mon", "wed"], at: "06:45" })).body.routine).toMatchObject({ time: "06:45", days: ["mon", "wed"] });
  expect((await call("POST", `/v1/routines/${id}/log`, { state: "done" })).body.routines[0].doneToday).toBe("done");
  expect((await call("POST", "/v1/rhythm/today", {})).body.routines[0].state).toBe("done");
  expect((await call("PUT", "/v1/rhythm/day", { wake: "6:00" })).body.day.wake).toBe("06:00");
  expect((await call("GET", "/v1/me/export")).body.routines.length).toBe(1);
  expect((await call("DELETE", `/v1/routines/${id}`)).body.routines).toEqual([]);
  expect((await call("PATCH", "/v1/routines/00000000-0000-0000-0000-000000000000", { minutes: 5 })).status).toBe(404);
  expect((await call("POST", "/v1/routines", { title: "x", at: "25:00" })).status).toBe(400);
});

it("New Year habits get their own time instead of nine", async () => {
  const goal = (title: string, habit: object) => ({ pillar: "health", title, habit });
  const res = await call("POST", "/v1/year/finish", {
    year: 2027, finishKey: "k1-abcdefgh",
    goals: [goal("Get fit", { action: "Go to the gym", every: "day", part: "morning" }), goal("Read more", { action: "Read 20 pages", every: "day" }), goal("Build", { action: "Write code", every: "weekday", time: "07:00" })],
  });
  expect(res.status).toBeLessThan(300);
  const rs = (await call("GET", "/v1/rhythm")).body.routines;
  expect(rs.some((r: any) => r.time === "09:00")).toBe(false);
  expect(new Set(rs.map((r: any) => r.time)).size).toBe(3);
  expect(rs.find((r: any) => r.title === "Read 20 pages").needs_when).toBe(true);
  expect(rs.find((r: any) => r.title === "Go to the gym").needs_when).toBe(false);
});
