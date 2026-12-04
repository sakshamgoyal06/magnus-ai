import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTurns, dayLabel, parseBlocks, parseInline, parseSse, plainText, type TurnRow } from "./chatLogic.ts";

test("sse: whole events out, the unfinished tail kept, pings dropped", () => {
  const a = parseSse('event: start\ndata: {}\n\n: ping\n\nevent: text\ndata: {"d":"Hel');
  assert.deepEqual(a.events, [{ event: "start", data: "{}" }]);
  const b = parseSse(a.rest + 'lo"}\n\nevent: done\r\ndata: {"reply":"Hello"}\r\n\r\n');
  assert.deepEqual(b.events.map((e) => e.event), ["text", "done"]);
  assert.equal(JSON.parse(b.events[0].data).d, "Hello");
  assert.equal(b.rest, "");
});

const at = (h: number) => new Date(2026, 11, 4, h).toISOString();
const row = (id: string, role: "me" | "magnus", h: number, extra: Partial<TurnRow> = {}): TurnRow => ({ id, role, createdAt: at(h), ...extra });

test("turns: question and answer together, one day label", () => {
  const out = buildTurns([row("a", "me", 9), row("a:r", "magnus", 9), row("b", "me", 10)], {}, new Date(2026, 11, 4, 12));
  assert.deepEqual(out.map((e) => e.type), ["day", "turn", "turn"]);
  assert.equal(out[0].type === "day" && out[0].label, "Today");
  const t = out[1];
  assert.ok(t.type === "turn" && t.reply?.id === "a:r");
  assert.ok(out[2].type === "turn" && out[2].reply === null);
});

test("turns: an edit keeps the earlier version, newest shown unless picked", () => {
  const rows = [
    row("a", "me", 9, { hidden: true }), row("a:r", "magnus", 9, { hidden: true }),
    row("b", "me", 9, { replaces: "a" }), row("b:r", "magnus", 9),
  ];
  const [, t] = buildTurns(rows);
  assert.ok(t.type === "turn");
  assert.equal(t.versions.length, 2);
  assert.equal(t.index, 1);
  assert.equal(t.me?.id, "b");
  const [, old] = buildTurns(rows, { b: 0 });
  assert.ok(old.type === "turn" && old.me?.id === "a" && old.reply?.id === "a:r");
});

test("turns: an answer whose question isn't on the phone still shows", () => {
  const out = buildTurns([row("x:r", "magnus", 9)]);
  assert.ok(out[1].type === "turn" && out[1].me === null && out[1].reply?.id === "x:r");
});

test("day labels", () => {
  const now = new Date(2026, 11, 4, 12);
  assert.equal(dayLabel(new Date(2026, 11, 3, 23), now), "Yesterday");
  assert.equal(dayLabel(new Date(2026, 11, 1), now), "Tuesday");
  assert.equal(dayLabel(new Date(2026, 10, 20), now), "20 Nov");
  assert.equal(dayLabel(new Date(2025, 10, 20), now), "20 Nov 2025");
});

test("markdown blocks", () => {
  const b = parseBlocks("# Plan\nFirst line\nsecond line\n\n- one\n- two\n  more\n1. a\n2. b\n> quoted\n```js\nconst x = 1;\n```\n---");
  assert.deepEqual(b.map((x) => x.type), ["h", "p", "ul", "ol", "quote", "code", "rule"]);
  assert.ok(b[1].type === "p" && b[1].text === "First line\nsecond line");
  assert.ok(b[2].type === "ul" && b[2].items[1] === "two more");
  assert.ok(b[5].type === "code" && b[5].lang === "js" && b[5].text === "const x = 1;");
});

test("markdown inline: bold, italic, code, links; underscores left alone", () => {
  const s = parseInline("**Kal** gym at *7*, run `npm test`, see [docs](https://x.dev/a) or https://y.dev/b. my_var stays");
  assert.deepEqual(s.map((x) => x.type), ["bold", "text", "italic", "text", "code", "text", "link", "text", "link", "text"]);
  const bare = s[8];
  assert.ok(bare.type === "link" && bare.url === "https://y.dev/b");
  assert.equal(plainText("**Hi** [docs](https://x.dev)\n\n- a\n- b"), "Hi docs (https://x.dev)\n\n• a\n• b");
});
