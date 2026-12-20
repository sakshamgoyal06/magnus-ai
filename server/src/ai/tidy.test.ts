import { describe, expect, it } from "vitest";
import { acceptTidy, shouldTidy, tidyPrompt } from "./tidy.js";

describe("voice tidy guards", () => {
  it("only tidies notes of 3+ words", () => {
    expect(shouldTidy("buy milk")).toBe(false);
    expect(shouldTidy("kal 6 baje call")).toBe(true);
    expect(shouldTidy(null)).toBe(false);
  });

  it("keeps the original when Haiku's answer doesn't look like the same note", () => {
    const o = "Paris so 6 but je Rohan ko call karna";
    expect(acceptTidy(o, "Parso 6 baje Rohan ko call karna.")).toBe("Parso 6 baje Rohan ko call karna.");
    expect(acceptTidy(o, "")).toBe(o);
    expect(acceptTidy(o, "Call.")).toBe(o);
    expect(acceptTidy(o, "Here's the tidied note: Parso 6 baje Rohan ko call karna. I fixed parso and baje.")).toBe(o);
    expect(acceptTidy(o, "Sure: Parso 6 baje Rohan ko call karna")).toBe(o);
    expect(acceptTidy(o, "“Parso 6 baje Rohan ko call karna.”")).toBe("Parso 6 baje Rohan ko call karna.");
  });

  it("puts known names first, deduped and capped", () => {
    const p = tidyPrompt({ text: "call ro", terms: ["Rohan", "Rohan", " Mummy ", "x".repeat(60)] });
    expect(p).toBe("KNOWN: Rohan, Mummy\n\nNOTE:\ncall ro");
    expect(tidyPrompt({ text: "a b c", terms: [] })).toBe("NOTE:\na b c");
  });
});
