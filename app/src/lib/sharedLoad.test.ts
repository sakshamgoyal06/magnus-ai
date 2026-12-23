import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedLoads } from "./sharedLoad.ts";
import { waitingToSend } from "./logic.ts";

function server() {
  const asks: ((v: string) => void)[] = [];
  return { asks, fetcher: () => new Promise<string>((r) => { asks.push(r); }) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("blocks showing the same thing share one request", async () => {
  const s = server(); const load = sharedLoads(() => 0);
  const both = Promise.all([load("week", s.fetcher, false), load("week", s.fetcher, false)]);
  assert.equal(s.asks.length, 1);
  s.asks[0]!("a");
  assert.deepEqual(await both, ["a", "a"]);
  void load("week", s.fetcher, false);
  assert.equal(s.asks.length, 2, "once answered, the next look asks again");
});

test("a change while loading asks once more, and changes announced together ask once", async () => {
  let now = 0; const s = server(); const load = sharedLoads(() => now);
  const first = load("unsorted", s.fetcher, true);
  void load("unsorted", s.fetcher, true);
  assert.equal(s.asks.length, 1);
  now = 500;
  const later = [load("unsorted", s.fetcher, true), load("unsorted", s.fetcher, true)];
  s.asks[0]!("before");
  assert.equal(await first, "before");
  await tick();
  assert.equal(s.asks.length, 2);
  s.asks[1]!("after");
  assert.deepEqual(await Promise.all(later), ["after", "after"]);
});

test("a failed request doesn't block the next one", async () => {
  const load = sharedLoads(() => 0);
  await assert.rejects(load("x", () => Promise.reject(new Error("offline")), false));
  assert.equal(await load("x", () => Promise.resolve("ok"), false), "ok");
});

test("the waiting strip: nothing while a message is on its way or being answered", () => {
  assert.equal(waitingToSend([{ id: "a", attempts: 0 }], new Set(["a"])), 0);
  // Sent a second message while the first is still being answered: it goes next, nothing is wrong.
  assert.equal(waitingToSend([{ id: "a", attempts: 0 }, { id: "b", attempts: 0 }], new Set(["a"])), 0);
});

test("the waiting strip: shows once something really didn't go, with what's behind it", () => {
  assert.equal(waitingToSend([{ id: "a", attempts: 1 }], new Set()), 1);
  assert.equal(waitingToSend([{ id: "a", attempts: 2 }, { id: "b", attempts: 0 }], new Set()), 2);
  // Trying again keeps it up until it's through; a new message on its way isn't counted.
  assert.equal(waitingToSend([{ id: "a", attempts: 1 }, { id: "b", attempts: 0 }], new Set(["a", "b"])), 1);
});
