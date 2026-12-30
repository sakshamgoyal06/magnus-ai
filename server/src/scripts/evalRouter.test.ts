import { describe, expect, it } from "vitest";
import type { Brain, BrainInput } from "../ai/brain.js";
import { checkToolCall } from "../ai/brain.js";
import { callUsd, CORE, Meter, score, WORST_CASE_USD } from "./evalRouter.js";

describe("router eval scoring", () => {
  it("counts each expected thing once, by kind and list", () => {
    expect(score([{ kind: "reminder" }, { kind: "list_item", list: "watch" }], [{ kind: "list_item", list: "watch" }, { kind: "reminder", list: null }]))
      .toEqual({ right: 2, extra: 0, exact: true });
    expect(score([{ kind: "list_item", list: "watch" }], [{ kind: "list_item", list: "read" }])).toEqual({ right: 0, extra: 1, exact: false });
  });

  it("treats a new list by the expected name as right, and talk as nothing filed", () => {
    expect(score([{ kind: "list_item", list: "Goa trip" }], [{ kind: "list_item", list: "new:Goa trip" }]).exact).toBe(true);
    expect(score([{ kind: "talk" }], [{ kind: "journal", list: null }])).toEqual({ right: 0, extra: 0, exact: true });
    expect(score([{ kind: "talk" }], [{ kind: "moment", list: null }]).exact).toBe(false);
  });
});

describe("when expectations", () => {
  it("needs a date or time when the case asks for one", () => {
    expect(score([{ kind: "todo", when: true }], [{ kind: "todo", list: null, when: false }]).exact).toBe(false);
    expect(score([{ kind: "todo", when: true }], [{ kind: "todo", list: null, when: true }]).exact).toBe(true);
    expect(score([{ kind: "todo" }], [{ kind: "todo", list: null, when: false }]).exact).toBe(true);
  });
});

describe("what a run costs", () => {
  it("prices input, output and both kinds of caching for the model that answered", () => {
    const u = { input: 1000, output: 1000, cacheRead: 10_000, cacheWrite: 10_000 };
    expect(callUsd("claude-sonnet-5-5", u)).toBeCloseTo(0.039, 6);
    expect(callUsd("claude-haiku-5-5", u)).toBeCloseTo(0.00195, 6);
    expect(callUsd("claude-new-model", u)).toBeGreaterThan(callUsd("claude-sonnet-5-5", u));
  });

  it("allows for the worst case: both models writing to their limit", () => {
    const full = { input: 3000, output: 8000, cacheRead: 0, cacheWrite: 12_000 };
    expect(callUsd("claude-haiku-5-5", full) + callUsd("claude-sonnet-5-5", full)).toBeLessThan(WORST_CASE_USD);
  });

  it("stops before a case that could go over the limit, and keeps why answers failed", async () => {
    const meter = new Meter();
    const brain = meter.watch({
      async process() { return { actions: [], reply: null, invalid: 1, model: "claude-sonnet-5-5", problems: ["save_item title too_big"], usage: { input: 0, output: 10_000, cacheRead: 0 } }; },
    } as Brain);
    let ran = 0;
    while (meter.room(0.3)) { await brain.process({} as BrainInput); ran++; }
    expect(ran).toBe(2);
    expect(meter.usd).toBeLessThanOrEqual(0.3);
    expect(meter.problems[0]).toBe("save_item title too_big");
    expect(new Meter().room(null)).toBe(true);
  });

  it("names the field that failed, never its value", () => {
    const r = checkToolCall("save_item", { type: "todo", title: "Secret plan", due_date: "tomorrow-ish" });
    expect(r).toEqual({ ok: false, problems: ["save_item due_date invalid_format"] });
  });

  it("has 25 different core lines", () => expect(new Set(CORE).size).toBe(25));
});
