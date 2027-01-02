import { describe, expect, it } from "vitest";
import type { Card } from "./captures.js";
import { confirmation } from "./confirm.js";

const names = (slug: string) => ({ read: "Read", watch: "Watch" })[slug] ?? null;
const saved = (type: string, list: string | null = null) => ({ kind: "saved", item: { type, list, title: "x" } }) as unknown as Card;

describe("the app's own confirmation", () => {
  it("counts only what was stored", () => {
    expect(confirmation([saved("list_item", "read"), saved("list_item", "read"), saved("todo")], names)).toBe("Added 2 things to Read and 1 to-do.");
    expect(confirmation([saved("reminder")], names)).toBe("Added 1 reminder.");
    expect(confirmation([saved("list_item", "watch")], names)).toBe("Added to Watch.");
    expect(confirmation([], names)).toBeNull();
  });
  it("says what changed, and what was already there", () => {
    const done = { kind: "updated", item: { title: "x" }, action: "done" } as unknown as Card;
    const dup = { kind: "duplicate", item: { title: "x" }, existing: {} } as unknown as Card;
    expect(confirmation([{ kind: "person", created: true, person: { name: "Nina Jr." } } as unknown as Card], names)).toBe("Added Nina Jr.");
    expect(confirmation([done, dup], names)).toBe("Marked done. Already saved, so not added again.");
  });
  it("is silent for a card that only asks", () => {
    expect(confirmation([{ kind: "place_choices", query: "q", near: null, choices: [], itemId: null, itemTitle: null } as Card], names)).toBeNull();
  });
});
