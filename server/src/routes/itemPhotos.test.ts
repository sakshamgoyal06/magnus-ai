import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrainOutput } from "../ai/brain.js";
import { createApp } from "../app.js";
import type { ScopedDb } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { MemoryPhotoStore } from "../domain/boardPhotos.js";

const TOKEN = "test-token-that-is-long-enough-123";
let db: ScopedDb;
let server: Server;
let base: string;
let photos: MemoryPhotoStore;
let answer: BrainOutput;

async function call(path: string, init: RequestInit = {}) {
  const res = await fetch(base + path, { ...init, headers: { authorization: `Bearer ${TOKEN}`, ...(init.headers as Record<string, string>) } });
  return { status: res.status, body: await res.json() as any };
}
const jpeg = (n = 1) => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, n])], { type: "image/jpeg" });

/** What the app sends for a message with photos: typed is "photo", dictated is "voice". */
async function say(clientId: string, text: string | null, n: number, kind = "photo") {
  const form = new FormData();
  form.append("clientId", clientId); form.append("kind", kind);
  if (text) form.append("text", text);
  for (let i = 0; i < n; i++) form.append("images", jpeg(i), `photo-${i}.jpg`);
  return call("/v1/captures", { method: "POST", body: form, headers: { "x-lifeos-features": "organize" } });
}
async function addPhoto(id: string, clientId: string, blob: Blob = jpeg()) {
  const form = new FormData();
  form.append("clientId", clientId); form.append("image", blob, "photo.jpg");
  return call(`/v1/items/${id}/photos`, { method: "POST", body: form });
}
const save = (type: string, title: string) => ({
  tool: "save_item", input: {
    type, title, list: null, original_text: title, pillar: "joy", due_date: null, remind_at: null, event_start: null, event_end: null,
    person: null, place: null, notes: null, group: null, poem_seed: null, url: null, fit: null, progress: null,
  },
});
const saves = (...a: ReturnType<typeof save>[]) => ({ invalid: 0, reply: "Kept it.", actions: a }) as unknown as BrainOutput;
const moments = async () => (await call("/v1/items?type=moment")).body.items as any[];

beforeEach(async () => {
  db = await createTestDb();
  photos = new MemoryPhotoStore();
  answer = saves(save("moment", "Chai on the terrace"));
  const app = createApp({
    db: db.root, brain: { async process() { return structuredClone(answer); } } as never,
    journaler: { async structure() { return { structured: null, invalid: true }; } }, transcriber: null, ownerToken: TOKEN,
    timeZone: "Asia/Kolkata", now: () => new Date("2026-12-24T12:00:00Z"), photos,
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.close(); await db.close(); });

describe("photos sent with a moment", () => {
  it.each(["photo", "voice"])("stay with it (%s message)", async (kind) => {
    const r = await say("moment-0001", "add a moment: chai on the terrace", 2, kind);
    const item = r.body.cards[0].item;
    expect(item.photos).toHaveLength(2);
    expect(Object.keys(item.photo_links)).toEqual(item.photos);
    expect([...photos.files.keys()].sort()).toEqual([...item.photos].sort());
    const [m] = await moments();
    expect(m.photos).toEqual(item.photos);
    expect(m.photo_links[m.photos[0]]).toMatch(/^https:/);
    // Links run out, so they're never part of what's stored.
    const [c] = await db.query<{ result: unknown }>(`select result from captures`);
    expect(JSON.stringify(c.result)).not.toContain("photo_links");
    // The queue sending it again changes nothing.
    await say("moment-0001", "add a moment: chai on the terrace", 2, kind);
    expect((await moments())[0].photos).toHaveLength(2);
  });

  it("go on the moment, not on other things saved with it", async () => {
    answer = saves(save("todo", "Buy more chai"), save("moment", "Chai on the terrace"));
    const r = await say("moment-0002", "note this, and buy more chai", 1);
    expect(r.body.cards.map((c: any) => c.item.photos.length)).toEqual([0, 1]);
  });

  it("aren't stored when no moment is saved", async () => {
    answer = saves(save("todo", "Pay the bill"));
    await say("moment-0003", "pay this", 1);
    expect(photos.files.size).toBe(0);
  });

  it("join a moment that's already there, and Undo takes only the new ones back", async () => {
    await say("moment-0004", "add a moment: chai on the terrace", 1);
    const r = await say("moment-0005", "add this to the chai moment", 1);
    expect(r.body.cards[0].kind).toBe("duplicate");
    expect((await moments())[0].photos).toHaveLength(2);
    await call(`/v1/captures/${r.body.captureId}/undo`, { method: "POST" });
    expect(await moments()).toHaveLength(1);
    expect((await moments())[0].photos).toHaveLength(1);
  });

  it("a photo Magnus had nothing to say about is kept as a moment with the photo", async () => {
    answer = { invalid: 0, reply: null, actions: [] } as unknown as BrainOutput;
    const r = await say("moment-0006", null, 1);
    expect(r.body.cards[0].kind).toBe("moment_fallback");
    expect((await moments())[0].photos).toHaveLength(1);
  });

  it("still save the moment when storage fails, and say so", async () => {
    photos.put = async () => { throw new Error("storage down"); };
    const r = await say("moment-0007", "add a moment", 1);
    expect(r.status).toBe(200);
    expect(r.body.reply).toContain("couldn't keep the photo");
    expect((await moments())[0].photos).toEqual([]);

    answer = { invalid: 0, reply: null, actions: [] } as unknown as BrainOutput;
    const f = await say("moment-0008", null, 1);
    expect(f.body.cards[0].kind).toBe("moment_fallback");
  });
});

describe("photos from the moment's page", () => {
  it("adds, ignores a repeat, and removes from storage too", async () => {
    const id = (await say("moment-0010", "add a moment", 0)).body.cards[0].item.id;
    const a = await addPhoto(id, "add-000001");
    expect(a.status).toBe(201);
    expect(a.body.photos).toHaveLength(1);
    await addPhoto(id, "add-000001");
    const b = await addPhoto(id, "add-000002");
    expect(b.body.photos).toHaveLength(2);

    const gone = await call(`/v1/items/${id}/photos?path=${encodeURIComponent(a.body.photos[0])}`, { method: "DELETE" });
    expect(gone.body.photos).toEqual([b.body.photos[1]]);
    expect(photos.files.size).toBe(1);
    expect((await call(`/v1/items/${id}`)).body.item.photo_links).toHaveProperty([b.body.photos[1]]);
  });

  it("refuses what isn't a photo, an unknown item, a path that isn't this item's, and an eleventh photo", async () => {
    const id = (await say("moment-0011", "add a moment", 0)).body.cards[0].item.id;
    expect((await addPhoto(id, "add-000001", new Blob(["x"], { type: "text/html" }))).status).toBe(415);
    expect((await addPhoto("00000000-0000-4000-8000-000000000000", "add-000001")).status).toBe(404);
    photos.files.set("someone/else.jpg", { data: Buffer.from("x"), mimeType: "image/jpeg" });
    await call(`/v1/items/${id}/photos?path=someone%2Felse.jpg`, { method: "DELETE" });
    expect(photos.files.has("someone/else.jpg")).toBe(true);
    for (let i = 0; i < 10; i++) expect((await addPhoto(id, `add-1000${i}0`)).status).toBe(201);
    expect((await addPhoto(id, "add-999999")).status).toBe(409);
  });
});
