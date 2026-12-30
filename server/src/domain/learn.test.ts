import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseToolCall, type Brain, type BrainAction, type BrainInput } from "../ai/brain.js";
import { createApp } from "../app.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { MemoryPhotoStore } from "./boardPhotos.js";
import { processCapture, undoCapture, type Card } from "./captures.js";
import { getItem, listItems } from "./items.js";
import type { LearnCard } from "./learn.js";
import { createPerson, listPeople, mergePeople } from "./people.js";
import { liveTrips } from "./trips.js";
import { listTrips } from "./weekBook.js";

const TOKEN = "test-token-that-is-long-enough-123";
const TZ = "Asia/Kolkata";
let db: ScopedDb, server: Server, base: string, photos: MemoryPhotoStore, now: Date, next: BrainAction[], seen: BrainInput[], n = 0;

const brain: Brain = { async process(i) { seen.push(i); return { actions: next, reply: null, invalid: 0, model: "claude-haiku-5-5" }; } };
const call = (tool: string, input: unknown) => { const a = parseToolCall(tool, input); if (!a) throw new Error(`bad ${tool}`); return a; };
const say = async (text: string, actions: BrainAction[], extra: { learn?: boolean; bedtime?: boolean } = {}) => {
  next = actions;
  return processCapture({ db, brain, timeZone: TZ, now: () => now, transcriber: null, organize: true, learn: extra.learn ?? true }, { clientId: `learn-${++n}`, kind: "text", text, bedtime: extra.bedtime });
};
const learnCard = (cards: Card[]) => cards.find((c): c is LearnCard => c.kind === "learn");
const trip = (o: object) => call("note_trip", { place: "Jaipur", ...o });
const pottery = (o: object = {}) => call("save_item", {
  type: "todo", title: "Look for blue pottery for Dad", list: "wishlist", place: "Jaipur", original_text: "remind me to look for blue pottery for Dad",
  due_date: "2027-02-01", remind_at: "2027-02-01T10:00:00+05:30", when_guessed: true, on_trip: true, confidence: 0.9, people: [{ name: "Dad", role: "for" }], ...o,
});
const hint = call("guess_likes", { person: "Dad", likes: "blue pottery" });
const ASK = "When I go to Jaipur in February, remind me to look for blue pottery for Dad.";

async function http(path: string, method = "GET", json?: unknown, body?: FormData) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${TOKEN}`, ...(json !== undefined ? { "content-type": "application/json" } : {}) }, body: json !== undefined ? JSON.stringify(json) : body });
  return { status: res.status, body: await res.json() as any };
}

beforeEach(async () => {
  db = await createTestDb(); photos = new MemoryPhotoStore(); now = new Date("2026-12-30T04:00:00Z"); next = []; seen = [];
  server = createApp({
    db: db.root, brain, journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN, timeZone: TZ, now: () => now, photos,
  }).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

describe("one message, three things learned", () => {
  it("keeps the trip and Dad, and only asks about the pottery", async () => {
    const r = await say(ASK, [pottery(), trip({ month: "2027-02" }), hint]);
    const card = learnCard(r.cards)!;
    expect(card.trips).toMatchObject([{ place: "Jaipur", month: "2027-02", starts_on: null, items: [{ title: "Look for blue pottery for Dad" }] }]);
    expect(card.people).toMatchObject([{ name: "Dad", relation: "father", isNew: true }]);
    expect(card.likes).toMatchObject([{ name: "Dad", text: "blue pottery", answer: null }]);
    expect((await listPeople(db))[0]!.tastes).toBeNull();
    expect((await listItems(db))[0]).toMatchObject({ due_date: "2027-02-01" });
  });

  it("yes adds it to Dad, taking it back removes it, and it is never asked twice", async () => {
    const r = await say(ASK, [pottery(), trip({ month: "2027-02" }), hint]);
    const dad = (await listPeople(db))[0]!;
    const answer = (a: string | null) => http(`/v1/captures/${r.captureId}/likes`, "POST", { personId: dad.id, text: "blue pottery", answer: a });
    expect((await answer("yes")).body.card.likes[0].answer).toBe("yes");
    await answer("yes");
    expect((await listPeople(db))[0]!.tastes).toBe("blue pottery");
    await answer(null);
    expect((await listPeople(db))[0]!.tastes).toBeNull();
    await answer("no");
    const again = await say("Also a pottery bowl for Dad please", [pottery({ title: "Pottery bowl for Dad" }), hint]);
    expect(learnCard(again.cards)).toBeUndefined();
  });

  it("undo takes back the trip, the person, the thing and a yes", async () => {
    const riya = await createPerson(db, { name: "Dad", relation: "father", tastes: "jasmine tea" });
    const r = await say(ASK, [pottery(), trip({ month: "2027-02", with: ["Aman"] }), hint]);
    await http(`/v1/captures/${r.captureId}/likes`, "POST", { personId: riya.id, text: "blue pottery", answer: "yes" });
    expect((await listPeople(db)).find((p) => p.id === riya.id)!.tastes).toBe("jasmine tea; blue pottery");
    expect(await undoCapture(db, r.captureId, TZ, now)).toBe(true);
    expect(await liveTrips(db, "2026-12-30")).toEqual([]);
    expect((await listPeople(db)).map((p) => [p.name, p.tastes])).toEqual([["Dad", "jasmine tea"]]);
    expect(await listItems(db)).toEqual([]);
    expect((await http(`/v1/captures/${r.captureId}/likes`, "POST", { personId: riya.id, text: "blue pottery", answer: "yes" })).status).toBe(404);
  });

  it("asks nothing at bedtime, and older apps get no trips at all", async () => {
    const bed = await say(ASK, [pottery(), trip({ month: "2027-02" }), hint], { bedtime: true });
    expect(learnCard(bed.cards)).toMatchObject({ people: [], likes: [], trips: [{ place: "Jaipur" }] });
    const old = await say("Goa in March, get sunscreen for Dad", [trip({ place: "Goa", month: "2027-03" })], { learn: false });
    expect(learnCard(old.cards)).toBeUndefined();
    expect(seen[1]!.learn).toBeNull();
    expect((await liveTrips(db, "2026-12-30")).map((t) => t.place)).toEqual(["Jaipur"]);
  });
});

describe("trips", () => {
  it("moves what waits for the trip when the days are known, and leaves a day they chose", async () => {
    await say(ASK, [pottery(), trip({ month: "2027-02" })]);
    await say("book Jaipur flights by 10 January", [call("save_item", { type: "todo", title: "Book Jaipur flights", due_date: "2027-01-10", when_guessed: false, on_trip: false })]);
    expect(seen[1]!.learn!.trips[0]).toMatch(/^Jaipur \| sometime in 2027-02, days not said \| who's going not said \| to do for it: Look for blue pottery/);
    const r = await say("Jaipur is 12 to 18 Feb with Aman, we'll stay in Amer", [trip({ place: "Jaipur trip", starts_on: "2027-02-12", ends_on: "2027-02-18", with: ["Aman"], note: "Stay in Amer" })]);
    const [t] = await liveTrips(db, "2026-12-30");
    expect(t).toMatchObject({ place: "Jaipur", starts_on: "2027-02-12", ends_on: "2027-02-18", note: "Stay in Amer" });
    const items = await listItems(db);
    expect(items.find((i) => /pottery/.test(i.title))).toMatchObject({ due_date: "2027-02-12", remind_at: "2027-02-12T04:30:00.000Z" });
    expect(items.find((i) => /flights/.test(i.title))).toMatchObject({ due_date: "2027-01-10" });
    await undoCapture(db, r.captureId, TZ, now);
    expect((await liveTrips(db, "2026-12-30"))[0]).toMatchObject({ starts_on: null, month: "2027-02", note: null, people: [] });
    expect((await listItems(db)).find((i) => /pottery/.test(i.title))).toMatchObject({ due_date: "2027-02-01" });
  });

  it("waits without a made-up day when no date was said, then gets the first day", async () => {
    const r = await say("When I go to Jaipur, remind me to look for blue pottery for Dad", [pottery({ due_date: "2027-01-03", remind_at: "2027-01-03T10:00:00+05:30" }), trip({})]);
    const saved = r.cards.find((c) => c.kind === "saved")!;
    expect(saved).toMatchObject({ item: { due_date: null, remind_at: null } });
    expect(saved).not.toHaveProperty("whenGuessed");
    const id = learnCard(r.cards)!.trips[0]!.id;
    const bad = await http(`/v1/trips/${id}`, "PATCH", { startsOn: "2027-02-12", endsOn: "2027-02-01" });
    expect(bad).toMatchObject({ status: 400, body: { error: "The last day is before the first one" } });
    const ok = await http(`/v1/trips/${id}`, "PATCH", { startsOn: "2027-02-12", endsOn: "2027-02-18", addPerson: "Riya", note: "Houseboat" });
    expect(ok.body).toMatchObject({ month: "2027-02", people: [{ name: "Riya" }], note: "Houseboat" });
    expect(await listItems(db)).toMatchObject([{ due_date: "2027-02-12", remind_at: "2027-02-12T04:30:00.000Z" }]);
  });

  it("a trip mentioned later picks up what was already waiting for that place, but not a travel wish", async () => {
    await say("look for blue pottery for Dad in Jaipur", [pottery()], { learn: false });
    await say("Jaipur someday", [call("save_item", { type: "list_item", title: "Jaipur", list: "travel" })], { learn: false });
    const r = await say("we're going to Jaipur in February", [trip({ month: "2027-02" })]);
    expect(learnCard(r.cards)!.trips[0]!.items.map((i) => i.title)).toEqual(["Look for blue pottery for Dad"]);
  });

  it("drops impossible dates, forgets a trip without losing its things, and shows a begun one in the Journal", async () => {
    const r = await say("Jaipur", [pottery(), trip({ starts_on: "2026-02-12", ends_on: "2026-02-18", month: "2026-02" })]);
    const t = learnCard(r.cards)!.trips[0]!;
    expect(t).toMatchObject({ starts_on: null, ends_on: null, month: null });
    await db.query(`update trips set starts_on = current_date - 3, ends_on = current_date + 2 where id = $1`, [t.id]);
    expect(await listTrips(db)).toMatchObject([{ id: `plan-${t.id}`, title: "Jaipur", by: "you" }]);
    expect((await http(`/v1/trips/${t.id}`, "DELETE")).body).toEqual({ ok: true });
    expect(await listTrips(db)).toEqual([]);
    expect(await getItem(db, t.items[0]!.id)).toMatchObject({ trip_id: null });
  });
});

describe("a person's photo", () => {
  const send = (id: string) => { const f = new FormData(); f.append("image", new Blob([new Uint8Array([0xff, 0xd8, 0xff, 1])], { type: "image/jpeg" }), "p.jpg"); return http(`/v1/people/${id}/photo`, "POST", undefined, f); };

  it("is stored privately, replaced, and taken off", async () => {
    const dad = await createPerson(db, { name: "Dad" });
    const one = await send(dad.id);
    expect(one.status).toBe(201);
    expect(one.body.photo_link).toMatch(/^https:/);
    const two = await send(dad.id);
    expect(two.body.photo).not.toBe(one.body.photo);
    expect([...photos.files.keys()]).toEqual([two.body.photo]);
    expect((await http("/v1/people")).body.people[0].photo_link).toBeTruthy();
    expect((await http(`/v1/people/${dad.id}/photo`, "DELETE")).body.photo).toBeNull();
    expect(photos.files.size).toBe(0);
  });

  it("moves along, with trips, when two rows turn out to be one person", async () => {
    const a = await createPerson(db, { name: "Maa" }), b = await createPerson(db, { name: "Dad" });
    await send(a.id);
    await say("Jaipur with Maa", [trip({ with: ["Maa"] })]);
    expect((await mergePeople(db, a.id, b.id))!.photo).toBeTruthy();
    expect((await http(`/v1/people/${b.id}`)).body).toMatchObject({ person: { photo_link: expect.any(String) }, trips: [{ place: "Jaipur", people: [{ name: "Dad" }] }] });
  });
});
