import { test } from "node:test";
import assert from "node:assert/strict";
import { labelFor, learnedPlaces, metresBetween, placeLabel, type Sample } from "./placeGuess.ts";

const home = { lat: 28.6139, lng: 77.209 };
const work = { lat: 28.5355, lng: 77.391 };
const jitter = (p: { lat: number; lng: number }, k: number) => ({ lat: p.lat + k * 0.0002, lng: p.lng - k * 0.0002 });

test("distance in metres", () => {
  assert.ok(Math.abs(metresBetween(home, { lat: home.lat + 0.001, lng: home.lng }) - 111) < 2);
});

test("home is learned from late nights, work from weekday hours away from home", () => {
  const samples: Sample[] = [
    ...[0, 1, 2, 3, 4].map((k) => ({ ...jitter(home, k), hour: 23, weekday: 2 })),
    ...[0, 1, 2, 3, 4].map((k) => ({ ...jitter(work, k), hour: 11, weekday: 3 })),
    { ...work, hour: 23, weekday: 6 },
  ];
  const places = learnedPlaces(samples);
  assert.deepEqual(places.map((p) => p.name), ["home", "work"]);
  assert.ok(metresBetween(places[0], home) < 100);
  assert.equal(learnedPlaces(samples.slice(0, 3)).length, 0); // too few to tell
});

test("a position becomes a label, never coordinates", () => {
  const known = [{ name: "Ghar", ...home, radius: 150 }, { name: "Office", ...work, radius: 150 }, { name: "DMart", lat: 28.7, lng: 77.1, radius: 150 }];
  assert.equal(labelFor(home, known), "home");
  assert.equal(labelFor(work, known), "work");
  assert.equal(labelFor({ lat: 28.7, lng: 77.1 }, known), "dmart");
  assert.equal(labelFor({ lat: 19.07, lng: 72.87 }, known), "out");
  assert.equal(labelFor({ lat: 19.07, lng: 72.87 }, known.slice(2)), null); // home unknown: can't say "out"
  assert.equal(placeLabel("My Home"), "home");
});
