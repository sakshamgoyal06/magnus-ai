import { expect, it } from "vitest";
import { HAND_OUT_MS, handOut } from "./handOut.js";

it("gives each thing to one request, and offers it again if it was never marked seen", () => {
  let now = 1_000;
  const fresh = handOut(() => now);
  expect(fresh([{ id: "a" }])).toEqual([{ id: "a" }]);
  now += 400; // the app's second request, before "seen" arrives
  expect(fresh([{ id: "a" }, { id: "b" }])).toEqual([{ id: "b" }]);
  now += HAND_OUT_MS;
  expect(fresh([{ id: "a" }])).toEqual([{ id: "a" }]);
});
