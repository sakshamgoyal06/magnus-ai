import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainInput, BrainOutput, SaveItem } from "../ai/brain.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { GoogleMaps } from "../google/maps.js";
import { processCapture, undoCapture, type CaptureDeps } from "./captures.js";
import { createItem, getItem } from "./items.js";
import {
  dayStops, deletePlace, distanceM, linkItemPlace, listPlaces, navigateUrl, orderStops, planDayRoute, restorePlace, savePlace, timeStops,
  type PlaceFinder, type PlaceHit, type RouteStopInput,
} from "./places.js";

const blank: SaveItem = {
  type: "todo", title: "", list: null, original_text: null, pillar: null, due_date: null, remind_at: null,
  event_start: null, event_end: null, person: null, place: null, notes: null, group: null, poem_seed: null,
  url: null, goal_id: null, fit: null, progress: null,
};

class FakeBrain implements Brain {
  calls: BrainInput[] = [];
  constructor(private respond: (i: BrainInput) => BrainOutput) {}
  async process(i: BrainInput) { this.calls.push(i); return this.respond(i); }
}

const home = { lat: 12.9716, lng: 77.5946 }; // central Bengaluru
const hit = (name: string, lat: number, lng: number): PlaceHit => ({
  googlePlaceId: `g-${name}`, name, address: `${name} Road`, type: "Car repair", lat, lng, mapsUrl: `https://maps.google.com/?cid=${name}`,
});

class FakeFinder implements PlaceFinder {
  searches: { query: string; near: unknown }[] = [];
  routes = 0;
  async search(query: string, near: unknown) {
    this.searches.push({ query, near });
    return [hit("Honda Indiranagar", 12.978, 77.64), hit("Honda Koramangala", 12.935, 77.624)];
  }
  async route(points: { lat: number; lng: number }[]) {
    this.routes++;
    return { legs: points.slice(1).map(() => ({ durationS: 600, distanceM: 3000 })), polyline: "abc", durationS: 600 * (points.length - 1), distanceM: 3000 * (points.length - 1) };
  }
}

let db: Db;
const now = () => new Date("2026-12-22T05:30:00Z"); // 11:00 IST
const deps = (brain: Brain, finder: PlaceFinder | null = new FakeFinder()): CaptureDeps => ({
  db, brain, timeZone: "Asia/Kolkata", now, transcriber: null, organize: true, places: { finder },
});
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

describe("places store", () => {
  it("keeps one row per Google place and moves a pin of the same name", async () => {
    const a = await savePlace(db, { name: "Honda", source: "search", lat: 1, lng: 2, googlePlaceId: "g1" });
    const b = await savePlace(db, { name: "Honda again", source: "search", lat: 1, lng: 2, googlePlaceId: "g1", address: "100ft Rd" });
    expect(b.created).toBe(false);
    expect(b.place.id).toBe(a.place.id);
    expect(b.place.address).toBe("100ft Rd");

    const p1 = await savePlace(db, { name: "Car parking", source: "pin", lat: 12.9, lng: 77.6, note: "B2" });
    const p2 = await savePlace(db, { name: "car parking", source: "pin", lat: 13.0, lng: 77.7 });
    expect(p2.place.id).toBe(p1.place.id);
    expect(p2.place.lat).toBe(13.0);
    expect(p2.place.note).toBe("B2");
    expect((await listPlaces(db)).length).toBe(2);
  });

  it("delete unlinks items and restore links them back", async () => {
    const { place } = await savePlace(db, { name: "DMart", source: "map", lat: 12.9, lng: 77.6 });
    const item = await createItem(db, { type: "shopping", title: "Atta" });
    const linked = await linkItemPlace(db, item.id, place.id);
    expect(linked!.place_id).toBe(place.id);
    expect(linked!.place).toBe("DMart");
    const gone = await deletePlace(db, place.id);
    expect(gone!.itemIds).toEqual([item.id]);
    expect((await getItem(db, item.id))!.place_id).toBeNull();
    await restorePlace(db, place.id, gone!.itemIds);
    expect((await getItem(db, item.id))!.place_id).toBe(place.id);
  });

  it("finds today's stops: due, slipped, timed, and events", async () => {
    const { place } = await savePlace(db, { name: "Service center", source: "search", lat: 12.98, lng: 77.64, googlePlaceId: "g-sc" });
    const a = await createItem(db, { type: "todo", title: "Car service", dueDate: "2026-12-22" });
    const b = await createItem(db, { type: "todo", title: "Slipped errand", dueDate: "2026-12-20" });
    const c = await createItem(db, { type: "todo", title: "Next week", dueDate: "2026-12-29" });
    const d = await createItem(db, { type: "event", title: "Dinner", eventStart: "2026-12-22T20:00:00+05:30", eventEnd: "2026-12-22T21:30:00+05:30" });
    for (const i of [a, b, c, d]) await linkItemPlace(db, i.id, place.id);
    const stops = await dayStops(db, "2026-12-22", "Asia/Kolkata");
    expect(stops.map((s) => s.title).sort()).toEqual(["Car service", "Dinner", "Slipped errand"]);
    const dinner = stops.find((s) => s.title === "Dinner")!;
    expect(dinner.at).toBeTruthy();
    expect(dinner.stayMin).toBe(90);
    expect(dinner.googlePlaceId).toBe("g-sc");
  });
});

describe("day route", () => {
  const stop = (key: string, lat: number, lng: number, at: string | null = null): RouteStopInput => ({ key, title: key, placeName: key, lat, lng, at });

  it("keeps fixed times in order and fits errands where they add the least", () => {
    const near = stop("near", 12.975, 77.6);
    const far = stop("far", 13.05, 77.6);
    const fixed = stop("dinner", 13.06, 77.6, "2026-12-22T20:00:00+05:30");
    const order = orderStops(home, [fixed, far, near]).map((s) => s.key);
    // near first on the way, far just before dinner (which is next to it)
    expect(order).toEqual(["near", "far", "dinner"]);
    const two = orderStops(home, [stop("lunch", 12.98, 77.6, "2026-12-22T13:00:00+05:30"), stop("tea", 12.99, 77.6, "2026-12-22T11:30:00+05:30")]);
    expect(two.map((s) => s.key)).toEqual(["tea", "lunch"]);
  });

  it("times stops from now, says when to leave for the first fixed one, and flags lateness", () => {
    const start = new Date("2026-12-22T05:30:00Z");
    const ordered = [stop("errand", 0, 0), stop("meeting", 0, 0, "2026-12-22T06:30:00Z")];
    const { stops, leaveBy } = timeStops(start, ordered, [{ durationS: 600, distanceM: 1 }, { durationS: 1200, distanceM: 1 }]);
    // 10 min there + 20 min errand + 20 min to the meeting = leave 50 min before 06:30
    expect(leaveBy).toBe("2026-12-22T05:40:00.000Z");
    expect(stops[0].arriveAt).toBe("2026-12-22T05:40:00.000Z");
    expect(stops[1].arriveAt).toBe("2026-12-22T06:30:00.000Z");
    expect(stops[1].late).toBe(false);
    const tight = timeStops(start, [stop("meeting", 0, 0, "2026-12-22T05:35:00Z")], [{ durationS: 1800, distanceM: 1 }]);
    expect(tight.stops[0].late).toBe(true);
  });

  it("uses the map service when it can, and straight-line guesses when it can't", async () => {
    const finder = new FakeFinder();
    const stops = [stop("a", 12.98, 77.6), stop("b", 12.99, 77.61)];
    const r = await planDayRoute(finder, home, stops, "two_wheeler", now());
    expect(r.estimated).toBe(false);
    expect(r.polyline).toBe("abc");
    expect(r.totalMin).toBe(20);
    expect(r.navigateUrl).toContain("travelmode=two-wheeler");
    const offline = await planDayRoute(null, home, stops, "drive", now());
    expect(offline.estimated).toBe(true);
    expect(offline.stops.every((s) => s.travelMin >= 0)).toBe(true);
  });

  it("builds a Google Maps link with the stops in order", () => {
    const url = new URL(navigateUrl(home, [
      { lat: 1, lng: 2, googlePlaceId: "A" }, { lat: 3, lng: 4, googlePlaceId: "B" }, { lat: 5, lng: 6, googlePlaceId: "C" },
    ], "drive"));
    expect(url.searchParams.get("origin")).toBe(`${home.lat},${home.lng}`);
    expect(url.searchParams.get("destination")).toBe("5,6");
    expect(url.searchParams.get("destination_place_id")).toBe("C");
    expect(url.searchParams.get("waypoints")).toBe("1,2|3,4");
    expect(url.searchParams.get("waypoint_place_ids")).toBe("A|B");
  });

  it("measures distance", () => {
    expect(Math.round(distanceM({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) / 1000)).toBe(111);
  });
});

describe("Magnus and places", () => {
  it("pins where the phone is, moves it next time, and Undo puts it back", async () => {
    const brain = new FakeBrain(() => ({ reply: "Pinned.", invalid: 0, actions: [{ tool: "pin_place", input: { name: "Car parking", note: "B2 near pillar 14", for_item: null } }] }));
    const r = await processCapture(deps(brain), { clientId: "pin-1", kind: "text", text: "this is where I parked, B2 near pillar 14", here: { lat: 12.97, lng: 77.59 } });
    expect(brain.calls[0].places).toMatchObject({ here: true, canSearch: true });
    const card = r.cards[0];
    expect(card.kind).toBe("place");
    if (card.kind !== "place") throw new Error();
    expect(card.place).toMatchObject({ name: "Car parking", kind: "pin", note: "B2 near pillar 14", lat: 12.97 });

    const r2 = await processCapture(deps(brain), { clientId: "pin-2", kind: "text", text: "parked here", here: { lat: 12.99, lng: 77.61 } });
    expect(r2.cards[0]).toMatchObject({ kind: "place", created: false });
    expect((await listPlaces(db)).map((p) => p.lat)).toEqual([12.99]);
    await undoCapture(db, r2.captureId, "Asia/Kolkata", now());
    expect((await listPlaces(db)).map((p) => p.lat)).toEqual([12.97]);
    await undoCapture(db, r.captureId, "Asia/Kolkata", now());
    expect(await listPlaces(db)).toEqual([]);
  });

  it("without a position, the card asks them to tap Pin where I am", async () => {
    const brain = new FakeBrain(() => ({ reply: "Tap below to pin it.", invalid: 0, actions: [{ tool: "pin_place", input: { name: "Chai stall", note: null, for_item: null } }] }));
    const r = await processCapture(deps(brain), { clientId: "pin-3", kind: "text", text: "remember this chai stall" });
    expect(brain.calls[0].places?.here).toBe(false);
    expect(r.cards[0]).toEqual({ kind: "place_pin", name: "Chai stall", note: null, itemId: null });
    expect(await listPlaces(db)).toEqual([]);
  });

  it("looks a place up for a to-do saved in the same message and offers the matches", async () => {
    const finder = new FakeFinder();
    const brain = new FakeBrain(() => ({
      reply: "Saved. Which service center? Pick one below.", invalid: 0,
      actions: [
        { tool: "find_place", input: { query: "Honda service center", near: null, for_item: "Get the car serviced" } },
        { tool: "save_item", input: { ...blank, title: "Get the car serviced", due_date: "2026-12-27" } },
      ],
    }));
    const r = await processCapture(deps(brain, finder), { clientId: "fp-1", kind: "text", text: "get the car serviced this saturday", here: home });
    expect(finder.searches).toEqual([{ query: "Honda service center", near: home }]);
    const choices = r.cards.find((c) => c.kind === "place_choices");
    if (choices?.kind !== "place_choices") throw new Error("no choices card");
    expect(choices.choices.map((c) => c.name)).toEqual(["Honda Indiranagar", "Honda Koramangala"]);
    const saved = r.cards.find((c) => c.kind === "saved");
    expect(saved && "item" in saved ? choices.itemId === saved.item.id : false).toBe(true);
    expect(choices.itemTitle).toBe("Get the car serviced");
    // Nothing saved until they tap one
    expect(await listPlaces(db)).toEqual([]);
  });

  it("searches the area they named instead of where they are", async () => {
    const finder = new FakeFinder();
    const brain = new FakeBrain(() => ({ reply: "Here's what I found.", invalid: 0, actions: [{ tool: "find_place", input: { query: "Toit", near: "Indiranagar", for_item: null } }] }));
    await processCapture(deps(brain, finder), { clientId: "fp-2", kind: "text", text: "where's Toit in Indiranagar", here: home });
    expect(finder.searches).toEqual([{ query: "Toit Indiranagar", near: null }]);
  });

  it("says when search isn't set up, without failing the message", async () => {
    const brain = new FakeBrain(() => ({ reply: "Let me look.", invalid: 0, actions: [{ tool: "find_place", input: { query: "dentist", near: null, for_item: null } }] }));
    const r = await processCapture(deps(brain, null), { clientId: "fp-3", kind: "text", text: "dentist near me?" });
    expect(brain.calls[0].places?.canSearch).toBe(false);
    expect(r.cards[0]).toMatchObject({ kind: "place_choices", choices: [], error: "Map search isn't set up yet." });
  });

  it("points a new item at a saved place, and ignores made-up ids", async () => {
    const { place } = await savePlace(db, { name: "DMart", source: "map", lat: 12.9, lng: 77.6 });
    const brain = new FakeBrain((i) => {
      expect(i.places?.lines[0]).toContain(`${place.id} | DMart`);
      return {
        reply: null, invalid: 0,
        actions: [
          { tool: "save_item", input: { ...blank, type: "shopping", title: "Atta", place_id: place.id } },
          { tool: "save_item", input: { ...blank, type: "shopping", title: "Dal", place_id: "00000000-0000-0000-0000-000000000000" } },
        ],
      };
    });
    const r = await processCapture(deps(brain), { clientId: "si-1", kind: "text", text: "atta and dal from dmart" });
    const items = r.cards.flatMap((c) => ("item" in c && c.item ? [c.item] : []));
    expect(items.find((i) => i.title === "Atta")).toMatchObject({ place_id: place.id, place: "DMart" });
    expect(items.find((i) => i.title === "Dal")!.place_id ?? null).toBeNull();
  });

  it("older apps get no place tools or cards", async () => {
    const brain = new FakeBrain(() => ({ reply: "ok", invalid: 0, actions: [{ tool: "pin_place", input: { name: "x", note: null, for_item: null } }] }));
    const r = await processCapture({ ...deps(brain), places: null }, { clientId: "old-1", kind: "text", text: "parked here", here: home });
    expect(brain.calls[0].places).toBeNull();
    expect(r.cards).toEqual([]);
  });
});

describe("Google Maps client", () => {
  it("asks only for cheap fields and reads places and routes", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const http = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const body = url.includes("searchText")
        ? { places: [{ id: "p1", displayName: { text: "Toit" }, shortFormattedAddress: "Indiranagar", location: { latitude: 12.97, longitude: 77.64 }, googleMapsUri: "https://maps.google.com/?cid=1", primaryTypeDisplayName: { text: "Brewpub" } }] }
        : { routes: [{ duration: "900s", distanceMeters: 5000, polyline: { encodedPolyline: "xyz" }, legs: [{ duration: "400s", distanceMeters: 2000 }, { duration: "500s", distanceMeters: 3000 }] }] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const maps = new GoogleMaps("key", http);
    const [p] = await maps.search("Toit", home, 3);
    expect(p).toMatchObject({ googlePlaceId: "p1", name: "Toit", address: "Indiranagar", type: "Brewpub" });
    expect(p.distanceM).toBeGreaterThan(4000);
    const mask = (calls[0].init.headers as Record<string, string>)["x-goog-fieldmask"];
    expect(mask).not.toMatch(/rating|openingHours/);
    const r = await maps.route([home, { lat: 12.98, lng: 77.6 }, { lat: 12.99, lng: 77.61 }], "two_wheeler");
    expect(r.legs).toEqual([{ durationS: 400, distanceM: 2000 }, { durationS: 500, distanceM: 3000 }]);
    expect(JSON.parse(String(calls[1].init.body)).travelMode).toBe("TWO_WHEELER");
  });

  it("turns a Google error into a readable message", async () => {
    const http = (async () => new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 400 })) as unknown as typeof fetch;
    await expect(new GoogleMaps("bad", http).search("x", null, 3)).rejects.toThrow("API key not valid");
  });
});
