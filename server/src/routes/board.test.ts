import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanChips, type BoardCoach } from "../ai/board.js";
import { createApp } from "../app.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { pickToday, type CardRow } from "../domain/board.js";
import { MemoryPhotoStore } from "../domain/boardPhotos.js";

const TOKEN = "test-token-that-is-long-enough-123";
let db: ScopedDb;
let server: Server;
let base: string;
let photos: MemoryPhotoStore;
let now = new Date("2026-12-15T04:00:00Z");
let coach: BoardCoach;

async function call(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` };
  if (init.json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(base + path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) }, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  return { status: res.status, body: await res.json() as any };
}

const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], { type: "image/jpeg" });

async function add(fields: Record<string, string>, withPicture = true) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (withPicture) form.append("image", jpeg(), "photo.jpg");
  return call("/v1/board/cards", { method: "POST", body: form });
}

async function goal(pillar: string, title: string, extra: Record<string, unknown> = {}) {
  return (await call("/v1/goals", { method: "POST", json: { pillar, title, ...extra } })).body;
}

beforeEach(async () => {
  db = await createTestDb();
  photos = new MemoryPhotoStore();
  now = new Date("2026-12-15T04:00:00Z");
  coach = { async suggest(i) { return { chips: i.stage === "obstacles" ? ["Leave doesn't get approved", "Money runs short", "Plans keep slipping"] : ["ask for leave in March", "split it into two weekends", "move it to September"], model: "claude-haiku-5-5", usage: { input: 100, output: 30 } }; } };
  const app = createApp({
    db: db.root, brain: { async process() { return { invalid: 0, reply: null, actions: [] }; } } as never,
    journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN,
    timeZone: "Asia/Kolkata", now: () => now, photos, boardCoach: { suggest: (i) => coach.suggest(i) },
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

describe("Board", () => {
  it("adds a picture to a goal with its plan, and shows it on the board with a signed link", async () => {
    const g = await goal("joy", "Ladakh road trip", { due_date: "2027-06-30" });
    const res = await add({
      clientId: "card-00001", goalId: g.id,
      woop: JSON.stringify({ obstacle: "Leave doesn't get approved", plan: "ask for leave in March", planWords: "march mein leave maang lunga" }),
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ pillar: "joy", title: "Ladakh road trip", state: "board", needsPlan: false });
    expect(res.body.woop.planWords).toBe("march mein leave maang lunga");
    expect(res.body.imageUrl).toMatch(/^https:\/\/photos\.test\//);
    expect(photos.files.size).toBe(1);

    // A retried upload with the same clientId doesn't make a second card.
    const again = await add({ clientId: "card-00001", goalId: g.id });
    expect(again.body.id).toBe(res.body.id);
    expect(photos.files.size).toBe(1);

    const board = await call("/v1/board");
    expect(board.body.cards).toHaveLength(1);
    expect(board.body.cards[0].goal.title).toBe("Ladakh road trip");
    expect(board.body.photosReady).toBe(true);
  });

  it("allows goal-less dreams, but they need a pillar and a name", async () => {
    expect((await add({ clientId: "dream-0001", title: "Play guitar again" })).status).toBe(400);
    const d = await add({ clientId: "dream-0002", title: "Play guitar again", pillar: "joy" });
    expect(d.body).toMatchObject({ goal: null, needsPlan: true });
  });

  it("keeps three cards a pillar: the fourth gets 409 with the cards to swap, or goes to Later", async () => {
    for (let n = 1; n <= 3; n++) expect((await add({ clientId: `health-000${n}`, title: `Health ${n}`, pillar: "health" })).status).toBe(201);
    const full = await add({ clientId: "health-0004", title: "Health 4", pillar: "health" });
    expect(full.status).toBe(409);
    expect(full.body.full).toBe(true);
    expect(full.body.cards).toHaveLength(3);
    expect(photos.files.size).toBe(3); // nothing stored for the refused one

    const swapped = await add({ clientId: "health-0004", title: "Health 4", pillar: "health", swapOutId: full.body.cards[0].id });
    expect(swapped.status).toBe(201);
    const later = await add({ clientId: "health-0005", title: "Health 5", pillar: "health", placement: "later" });
    expect(later.body.state).toBe("later");
    const board = await call("/v1/board");
    expect(board.body.cards.filter((c: any) => c.pillar === "health")).toHaveLength(3);
    expect(board.body.later.map((c: any) => c.title).sort()).toEqual(["Health 1", "Health 5"]);
  });

  it("moves a card to Came true and back with undo", async () => {
    const g = await goal("wealth", "Six-month emergency fund");
    const c = (await add({ clientId: "card-wealth1", goalId: g.id })).body;
    await call(`/v1/goals/${g.id}/close`, { method: "POST", json: { status: "done" } });
    expect((await call("/v1/board")).body.cards[0].goalDone).toBe(true);

    const done = await call(`/v1/board/cards/${c.id}/came-true`, { method: "POST", json: { kind: "close_enough" } });
    expect(done.body).toMatchObject({ state: "came_true", came_true_kind: "close_enough" });
    expect((await call("/v1/board")).body.cameTrue).toHaveLength(1);
    const undone = await call(`/v1/board/cards/${c.id}/undo-came-true`, { method: "POST" });
    expect(undone.body.state).toBe("board");
  });

  it("turns a dropped goal's card into a dream that remembers the goal", async () => {
    const g = await goal("health", "Run a 10K under 55 min");
    const c = (await add({ clientId: "card-run001", goalId: g.id })).body;
    await call(`/v1/goals/${g.id}/close`, { method: "POST", json: { status: "dropped" } });
    const after = (await call("/v1/board")).body.cards.find((x: any) => x.id === c.id);
    expect(after).toMatchObject({ goal: null, goal_id: null, was_goal: "Run a 10K under 55 min", state: "board" });
  });

  it("deletes the picture from storage with the card", async () => {
    const c = (await add({ clientId: "card-del001", title: "Bookshelf", pillar: "wisdom" })).body;
    expect(photos.files.size).toBe(1);
    expect((await call(`/v1/board/cards/${c.id}`, { method: "DELETE" })).body.ok).toBe(true);
    expect(photos.files.size).toBe(0);
    expect((await call(`/v1/board/cards/${c.id}`)).status).toBe(404);
  });

  it("replaces a picture and removes the old one", async () => {
    const c = (await add({ clientId: "card-pic001", title: "Bookshelf", pillar: "wisdom" })).body;
    const form = new FormData();
    form.append("image", jpeg(), "new.jpg");
    const res = await call(`/v1/board/cards/${c.id}/picture`, { method: "POST", body: form });
    expect(res.status).toBe(200);
    expect(res.body.image_path).not.toBe(c.image_path);
    expect([...photos.files.keys()]).toEqual([res.body.image_path]);
  });

  it("asks once about an overdue goal: push moves the date, let go drops the goal and frees the spot", async () => {
    const g = await goal("health", "Run a 10K", { due_date: "2026-11-30" });
    const c = (await add({ clientId: "card-over01", goalId: g.id })).body;
    expect(c.overdue).toBe(true);
    const pushed = await call(`/v1/board/cards/${c.id}/overdue`, { method: "POST", json: { action: "push", dueDate: "2027-01-31" } });
    expect(pushed.body).toMatchObject({ overdue: false });
    expect(pushed.body.goal.due_date).toBe("2027-01-31");

    const g2 = await goal("health", "Sleep by 11", { due_date: "2026-12-01" });
    const c2 = (await add({ clientId: "card-over02", goalId: g2.id })).body;
    const notNow = await call(`/v1/board/cards/${c2.id}/overdue`, { method: "POST", json: { action: "not_now" } });
    expect(notNow.body.overdue).toBe(false); // asked once
    const gone = await call(`/v1/board/cards/${c2.id}/overdue`, { method: "POST", json: { action: "let_go", note: "Not this season" } });
    expect(gone.body.state).toBe("let_go");
    const goals = (await call("/v1/goals")).body.goals.map((x: any) => x.title);
    expect(goals).not.toContain("Sleep by 11");
  });

  it("shows one card a day on Today, the same all day, and none in minimum viable day mode", async () => {
    const a = (await add({ clientId: "card-today1", title: "Guitar", pillar: "joy" })).body;
    const b = (await add({ clientId: "card-today2", title: "Bookshelf", pillar: "wisdom" })).body;
    const first = (await call("/v1/board/today")).body.card;
    expect(first.id).toBe(a.id);
    expect((await call("/v1/board/today")).body.card.id).toBe(a.id);

    now = new Date("2026-12-16T04:00:00Z");
    expect((await call("/v1/board/today")).body.card.id).toBe(b.id); // rotates
    await call(`/v1/board/cards/${b.id}/today`, { method: "POST", json: { action: "did", step: "Read 20 pages" } });
    expect((await call("/v1/board/today")).body.card).toBeNull(); // answered: nothing more today

    now = new Date("2026-12-17T04:00:00Z");
    await call("/v1/modes", { method: "POST", json: { kind: "mvd" } });
    expect((await call("/v1/board/today")).body.card).toBeNull();
  });

  it("rests a card for a week after two Not todays in a row", async () => {
    const a = (await add({ clientId: "card-skip01", title: "Guitar", pillar: "joy" })).body;
    for (const day of ["2026-12-15", "2026-12-16"]) {
      now = new Date(`${day}T04:00:00Z`);
      expect((await call("/v1/board/today")).body.card.id).toBe(a.id);
      await call(`/v1/board/cards/${a.id}/today`, { method: "POST", json: { action: "not_today" } });
    }
    now = new Date("2026-12-17T04:00:00Z");
    expect((await call("/v1/board/today")).body.card).toBeNull();
    now = new Date("2026-12-23T04:00:00Z");
    expect((await call("/v1/board/today")).body.card.id).toBe(a.id);
  });

  it("suggests chips from Haiku, and the built-in three when Haiku fails", async () => {
    const s = await call("/v1/board/suggest", { method: "POST", json: { stage: "obstacles", pillar: "joy", title: "Ladakh road trip" } });
    expect(s.body).toEqual({ chips: ["Leave doesn't get approved", "Money runs short", "Plans keep slipping"], builtIn: false });
    coach = { async suggest() { throw new Error("overloaded"); } };
    const f = await call("/v1/board/suggest", { method: "POST", json: { stage: "plans", pillar: "joy", title: "Ladakh road trip", obstacle: "Money runs short" } });
    expect(f.body).toEqual({ chips: ["do a 10-minute version", "set a new date tonight", "tell someone and ask for help"], builtIn: true });
  });

  it("refuses files that aren't pictures", async () => {
    const form = new FormData();
    form.append("clientId", "card-bad001"); form.append("title", "x"); form.append("pillar", "joy");
    form.append("image", new Blob(["hello"], { type: "text/plain" }), "a.txt");
    expect((await call("/v1/board/cards", { method: "POST", body: form })).status).toBe(415);
  });
});

describe("pickToday", () => {
  const card = (id: string, extra: Partial<CardRow> = {}): CardRow => ({
    id, client_id: id, goal_id: null, pillar: "joy", title: id, was_goal: null, image_path: null, woop: {}, state: "board",
    came_true_kind: null, came_true_at: null, last_shown_on: null, shown_count: 0, answered_on: null, skips_in_row: 0,
    hidden_until: null, last_tap_at: null, last_step: null, last_step_on: null, overdue_asked_at: null,
    created_at: `2026-12-0${id.length}T00:00:00Z`, updated_at: "", ...extra,
  });
  it("puts focus goals first among never-shown cards", () => {
    expect(pickToday([card("a"), card("bb", { goal_id: "g1" })], "2026-12-15", ["g1"])!.id).toBe("bb");
  });
  it("shows an ignored card at most weekly", () => {
    const ignored = card("a", { shown_count: 5, last_tap_at: null, last_shown_on: "2026-12-12" });
    expect(pickToday([ignored], "2026-12-15", [])).toBeNull();
    expect(pickToday([{ ...ignored, last_shown_on: "2026-12-07" }], "2026-12-15", [])!.id).toBe("a");
  });
});

describe("cleanChips", () => {
  it("tidies plan chips", () => {
    expect(cleanChips(["I will Ask for leave in March.", "then I'll move it", "move it", "a", "b"], "plans"))
      .toEqual(["ask for leave in March", "move it", "a"]);
  });
});
