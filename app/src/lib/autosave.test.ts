import assert from "node:assert/strict";
import { test } from "node:test";
import { Autosave, mergeText, type TextOp } from "./autosave.ts";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
function box(save?: (p: Record<string, string>) => unknown, pause = 10_000) {
  const saved: Record<string, string>[] = []; let done = 0;
  const a = new Autosave<Record<string, string>>({ pause, save: (p) => { saved.push(p); return save?.(p); }, done: () => { done++; } });
  return { a, saved, done: () => done };
}

test("a pause in typing saves the newest words once", async () => {
  const { a, saved } = box(undefined, 15);
  a.set({ notes: "Roses" }); a.set({ notes: "Roses are" });
  await tick(40);
  assert.deepEqual(saved, [{ notes: "Roses are" }]);
  assert.equal(a.state, "saved");
});

test("going straight back saves before the page is gone, and tells the app once", async () => {
  const { a, saved, done } = box();
  a.focus("notes"); a.set({ notes: "A poem" });
  a.blur("notes"); const left = a.leave();
  assert.deepEqual(saved, [{ notes: "A poem" }], "sent before anything is awaited");
  await left; await tick();
  assert.equal(done(), 1);
});

test("the app going to the background saves and leaves the box as it is", async () => {
  const { a, saved, done } = box();
  a.focus("notes"); a.set({ notes: "half a line " });
  await a.flush();
  assert.equal(saved.length, 1);
  assert.equal(a.typed.notes, "half a line ", "the space at the end is still there to go on from");
  assert.equal(done(), 0);
});

test("words typed while a save is on its way are saved too", async () => {
  let land = () => {};
  const { a, saved } = box(() => new Promise<void>((r) => { land = r; }));
  a.focus("notes"); a.set({ notes: "one" }); void a.flush();
  a.set({ notes: "one two" }); land(); await tick();
  assert.equal(a.typed.notes, "one two");
  void a.flush();
  assert.deepEqual(saved.at(-1), { notes: "one two" });
});

test("a save that was refused keeps the words and tries again", async () => {
  let ok = false;
  const { a, saved, done } = box(() => { if (!ok) throw new Error("no"); });
  a.set({ notes: "keep me" }); await a.leave();
  assert.equal(a.typed.notes, "keep me"); assert.equal(done(), 0); assert.notEqual(a.state, "saved");
  ok = true; await a.leave();
  assert.deepEqual(saved.at(-1), { notes: "keep me" }); assert.equal(done(), 1);
});

test("moving from Notes to the name keeps what's being typed in the name", async () => {
  const { a } = box();
  a.focus("notes"); a.set({ notes: "x" }); a.blur("notes"); a.focus("title"); a.set({ title: "New" });
  await a.leave();
  assert.deepEqual(a.typed, { title: "New" });
});

test("newer words replace waiting ones, and other boxes on the page come along", () => {
  const op = (key: string, json: Record<string, unknown>): TextOp => ({ key, method: "PATCH", path: key, json });
  const m = mergeText([op("a", { notes: "old", title: "T" }), op("b", { notes: "other page" }), op("a", { notes: "older" })], op("a", { notes: "new" }));
  assert.deepEqual(m.json, { title: "T", notes: "new" });
});
