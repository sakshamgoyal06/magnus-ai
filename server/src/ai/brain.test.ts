import { describe, expect, it } from "vitest";
import { parseToolCall } from "./brain.js";
import { CAPTURE_TOOLS } from "./claude.js";

/** Counts parameters whose schema is a union (anyOf or a type array), the way the API's strict-mode limit does. */
function unionParams(schema: unknown): number {
  if (!schema || typeof schema !== "object") return 0;
  const s = schema as Record<string, unknown>;
  let n = 0;
  const props = (s.properties ?? {}) as Record<string, Record<string, unknown>>;
  for (const p of Object.values(props)) {
    if (Array.isArray(p.anyOf) || Array.isArray(p.type)) n++;
    n += unionParams(p);
    if (Array.isArray(p.anyOf)) for (const a of p.anyOf) n += unionParams(a);
  }
  return n;
}

describe("capture tools", () => {
  it("stay under the API's limit of 16 union-typed parameters across strict tools", () => {
    const strict = CAPTURE_TOOLS.filter((t) => (t as { strict?: boolean }).strict);
    const total = strict.reduce((sum, t) => sum + unionParams(t.input_schema), 0);
    expect(total).toBeLessThanOrEqual(16);
  });

  it("accepts a save_item call that leaves out empty fields", () => {
    const a = parseToolCall("save_item", { type: "todo", title: "Call mom", fit: { energy: "low" } });
    expect(a?.tool).toBe("save_item");
    if (a?.tool !== "save_item") return;
    expect(a.input.list).toBeNull();
    expect(a.input.due_date).toBeNull();
    expect(a.input.fit).toEqual({ minutes: null, energy: "low", where: null, with: null, cost: null, tags: [], needs: null, vague: null, first_step: null });
    expect(a.input.progress).toBeNull();
  });

  it("still rejects a save_item call without a title", () => {
    expect(parseToolCall("save_item", { type: "todo" })).toBeNull();
  });
});

describe("spend tools", () => {
  it("accepts log_spend with fields left out, and rejects a bad amount", async () => {
    const { parseToolCall } = await import("./brain.js");
    expect(parseToolCall("log_spend", { amount: 450, reason: "lunch", category: "food" })).toMatchObject({
      tool: "log_spend", input: { amount: 450, reason: "lunch", merchant: null, spent_on: null },
    });
    expect(parseToolCall("log_spend", { amount: -5 })).toBeNull();
    expect(parseToolCall("edit_spend", { spend_id: "x", delete: true })).toMatchObject({ tool: "edit_spend", input: { delete: true, amount: null } });
  });
});
