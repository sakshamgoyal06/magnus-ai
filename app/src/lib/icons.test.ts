import assert from "node:assert/strict";
import { test } from "node:test";
import { GLYPHS } from "./icons/glyphs.ts";
import { listIcon, MODE_ICON, TYPE_ICON } from "./icons/pick.ts";

test("starter lists keep their own icon whatever they are renamed to", () => {
  assert.equal(listIcon("watch", "Sofa nights", "🍜"), "film-slate");
});
test("a list you made is read by name first, then its emoji, then its template", () => {
  assert.equal(listIcon("delhi-cafes", "Delhi cafes", "📍"), "coffee");
  assert.equal(listIcon("weekend", "Weekend", "🎮"), "game-controller");
  assert.equal(listIcon("weekend", "Weekend", "🦄", "checklist"), "list-checks");
  assert.equal(listIcon("weekend", "Weekend"), "folder");
});
test("words match whole, so Artist is not art and Reader is not read", () => {
  assert.equal(listIcon("artists", "Artists", null, "notes"), "note");
});
test("Hindi list names fall through to the emoji", () => {
  assert.equal(listIcon("list-7", "गाने", "🎵"), "music-notes");
});
test("every kind and mode has an icon that exists", () => {
  for (const n of [...Object.values(TYPE_ICON), ...Object.values(MODE_ICON)]) assert.ok(n in GLYPHS, n);
});
