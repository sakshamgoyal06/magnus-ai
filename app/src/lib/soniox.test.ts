import { test } from "node:test";
import assert from "node:assert/strict";
import { pcm16Level, sonioxConfig, sonioxProblem, TokenJoiner } from "./soniox.ts";

test("soniox: start message hints Hindi and English, raw 16-bit mono, terms capped", () => {
  const c = sonioxConfig({ model: "stt-rt-v6", sampleRate: 16000, lang: "en-IN", terms: Array.from({ length: 150 }, (_, i) => `w${i}`) });
  assert.equal(c.audio_format, "pcm_s16le");
  assert.equal(c.sample_rate, 16000);
  assert.equal(c.num_channels, 1);
  assert.deepEqual(c.language_hints, ["en", "hi"]);
  assert.equal(c.context.terms.length, 100);
  assert.deepEqual(sonioxConfig({ model: "m", sampleRate: 48000, lang: "hi-IN", terms: [] }).language_hints, ["hi", "en"]);
  assert.equal("api_key" in c, false);
});

test("soniox: finals kept once, non-finals replaced, control tokens dropped", () => {
  const j = new TokenJoiner();
  assert.deepEqual(j.apply([{ text: "kal", is_final: true }, { text: " sub", is_final: false }]), { finals: "kal", interim: "sub" });
  assert.deepEqual(j.apply([{ text: " subah", is_final: true }, { text: " 9 baje", is_final: false }]), { finals: "kal subah", interim: "9 baje" });
  assert.deepEqual(j.apply([{ text: " 9 baje", is_final: true }, { text: "<fin>", is_final: true }]), { finals: "kal subah 9 baje", interim: "" });
  assert.deepEqual(j.apply([{ text: " दूध", is_final: true }, { text: "<end>", is_final: true }]), { finals: "kal subah 9 baje दूध", interim: "" });
  j.apply([{ text: " lena", is_final: false }]);
  assert.equal(j.text(), "kal subah 9 baje दूध lena");
  j.reset();
  assert.equal(j.text(), "");
});

test("soniox: mic level on the recognizer's scale", () => {
  assert.equal(pcm16Level(new Int16Array(160).buffer), -2);
  const loud = new Int16Array(160).fill(16000);
  assert.ok(pcm16Level(loud.buffer) > 8);
  const soft = new Int16Array(160).fill(100);
  const v = pcm16Level(soft.buffer);
  assert.ok(v > -2 && v < 3, String(v));
});

test("soniox: errors read as words", () => {
  assert.match(sonioxProblem({ error_code: 402 }), /credit/);
  assert.match(sonioxProblem({ error_code: 500, error_message: "boom" }), /boom/);
});
