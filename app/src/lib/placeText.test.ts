import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePolyline, distanceText, fitCamera, metres } from "./placeText.ts";

test("decodes Google's example polyline", () => {
  const pts = decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
  assert.deepEqual(pts, [
    { latitude: 38.5, longitude: -120.2 }, { latitude: 40.7, longitude: -120.95 }, { latitude: 43.252, longitude: -126.453 },
  ]);
});

test("distance words", () => {
  assert.equal(distanceText(4), "10 m");
  assert.equal(distanceText(420), "420 m");
  assert.equal(distanceText(2345), "2.3 km");
  assert.equal(distanceText(23_456), "23 km");
  assert.equal(distanceText(null), null);
  assert.equal(Math.round(metres({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) / 1000), 111);
});

test("camera fits the points", () => {
  const c = fitCamera([{ lat: 12.9, lng: 77.5 }, { lat: 13.0, lng: 77.7 }])!;
  assert.ok(Math.abs(c.lat - 12.95) < 1e-9);
  assert.ok(c.zoom > 9 && c.zoom < 13);
  assert.equal(fitCamera([]), null);
});
