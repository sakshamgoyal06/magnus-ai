import { describe, expect, it } from "vitest";
import { score } from "./evalRouter.js";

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
