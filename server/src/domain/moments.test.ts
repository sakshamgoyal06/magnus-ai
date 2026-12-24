import { describe, expect, it } from "vitest";
import { momentTitle } from "./moments.js";

describe("moment titles", () => {
  it("keeps a short line as it is, in their own words", () => {
    expect(momentTitle("  Nani ne aaj phir wahi kahani sunayi ")).toBe("Nani ne aaj phir wahi kahani sunayi");
  });
  it("uses the first line, and cuts a long one at a word", () => {
    expect(momentTitle("Sunset at the fort\nThen chai with everyone")).toBe("Sunset at the fort");
    const long = momentTitle("word ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long.endsWith("word…")).toBe(true);
  });
});
