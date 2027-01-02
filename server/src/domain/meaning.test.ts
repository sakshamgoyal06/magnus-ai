import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Brain, BrainInput } from "../ai/brain.js";
import { localEmbedder, type Embedder } from "../ai/embed.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { processCapture } from "./captures.js";
import { createItem } from "./items.js";
import { closest, describeNear, passages, type Passage } from "./meaning.js";
import { inEnglishToo, searchTerms } from "./search.js";

/** Close when they share a topic, which is all the real model is asked for here. */
const TOPICS = [/italian|toscano|pasta/i, /electricity|power/i, /lake|walk/i];
const fake = (delay = 0): Embedder & { warmed: number } => ({
  warmed: 0,
  warm() { this.warmed++; },
  async embed(texts) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return texts.map((t) => { const v = TOPICS.map((x) => (x.test(t) ? 1 : 0)); const n = Math.hypot(...v) || 1; return new Float32Array(v.map((x) => x / n)); });
  },
});
const p = (id: string, text: string, kind: Passage["kind"] = "item"): Passage => ({ id, text, kind, day: "2026-12-01" });

describe("finding by meaning", () => {
  it("finds what shares no words, and leaves the rest", async () => {
    const near = await closest(fake(), "woh pasta wali jagah", [p("a", "Toscano"), p("b", "Renew passport"), p("c", "Loved the Italian dinner", "journal")]);
    expect(near.map((n) => n.passage.id)).toEqual(["a", "c"]);
    expect(describeNear(near).join("\n")).toContain("journal | Loved the Italian dinner");
  });
  it("never holds up an answer, and a broken model only means word search", async () => {
    expect(await closest(fake(200), "pasta", [p("a", "Toscano")], { waitMs: 20 })).toEqual([]);
    const broken: Embedder = { warm() {}, embed: async () => { throw new Error("gone"); } };
    expect(await closest(broken, "pasta", [p("a", "Toscano")])).toEqual([]);
  });
  it("knows everyday Hinglish words, for finding only", () => {
    expect(searchTerms("bijli ka bill bhar diya")).toContain("electricity");
    expect(inEnglishToo("chini kam karni hai")).toBe("chini kam karni hai (sugar)");
    expect(inEnglishToo("constructor hai")).toBe("constructor hai");
  });
});

describe("in chat", () => {
  let db: Db;
  beforeEach(async () => { db = await createTestDb(); });
  afterEach(async () => { await db.close(); });

  it("gives Magnus the thing they mean, with its id, and their earlier words", async () => {
    const item = await createItem(db, { type: "list_item", title: "Toscano", list: "food" });
    await createItem(db, { type: "todo", title: "Renew passport" });
    await db.query(`insert into captures (client_id, kind, text, status) values ('old', 'text', 'that pasta was the best I have had', 'processed')`);
    const seen: BrainInput[] = [];
    const brain: Brain = { async process(i) { seen.push(i); return { reply: "Toscano.", invalid: 0, actions: [] }; } };
    const embedder = fake();
    await processCapture({ db, brain, transcriber: null, timeZone: "Asia/Kolkata", organize: true, embedder }, { clientId: "q1", kind: "text", text: "which Italian place was it?" });
    expect(embedder.warmed).toBe(1);
    expect(seen[0]!.organize!.related.map((r) => r.id)).toEqual([item.id]);
    expect(seen[0]!.near!.join("\n")).toContain("best I have had");
    expect((await passages(db, null)).length).toBeGreaterThanOrEqual(3);
  });
});

// The real model, free to run: LIFEOS_MEANING_DIR=... npx vitest run src/domain/meaning.test.ts
const real = process.env.LIFEOS_MEANING_DIR ? localEmbedder(process.env.LIFEOS_MEANING_DIR) : null;
describe.skipIf(!real)("the real model", () => {
  afterEach(() => real?.close());
  it("finds at least 20 of 24 things asked for in other words or in Hinglish", async () => {
    const things = ["Toscano, Italian restaurant", "Meghana Foods biryani", "Chef (film)", "Salaam Bombay (film)", "Peaky Blinders (series)", "Sapiens (book)", "Cain's Jawbone, puzzle book",
      "Einstein lecture notes on relativity", "Pay the electricity bill", "Renew car insurance", "Get the laptop repaired", "Give the bike for servicing", "Call the plumber about the kitchen tap",
      "Order printer ink", "Renew passport", "File the GST return", "Silver anklet for the anniversary", "Running shoes", "Kindle Paperwhite", "Car parked at B2-14", "Wifi password is on the router sticker",
      "Rohan's son is Aarav", "Should we move to Bangalore?", "Jiyein Kyun (song)", "Ladakh in summer", "Dentist appointment", "Cut down on sugar", "Morning walk by the lake", "Buy milk and eggs",
      "Dhobi ko kapde dena", "Mummy ko call karna", "Update CV and send to Divyani", "Water the plants", "Return Omar's drill", "Buy gloves for Manali"];
    const asked: [string, string][] = [["that pasta place we wanted to try", "Toscano"], ["woh italian jagah", "Toscano"], ["bijli ka bill bhar diya", "electricity"], ["finished the mystery puzzle novel", "Cain"],
      ["bought the jewellery for our anniversary", "anklet"], ["gaadi kahan khadi ki thi", "B2-14"], ["what's the internet password", "Wifi"], ["e-reader I wanted", "Kindle"], ["dropped clothes at the laundry", "Dhobi"],
      ["spoke to mom today", "Mummy"], ["bike service ho gayi", "bike"], ["computer theek ho gaya", "laptop"], ["physics book I was reading", "Einstein"], ["daant ke doctor ke paas jaana hai kab", "Dentist"],
      ["should we shift cities", "Bangalore"], ["Rohan's kid's name", "Aarav"], ["chini kam karni hai", "sugar"], ["leak in the kitchen is fixed", "plumber"], ["tax filing done", "GST"], ["gaana jo guitar pe seekhna tha", "Jiyein"],
      ["sent my resume", "CV"], ["passport banwana hai", "passport"], ["returned the tool I borrowed", "drill"], ["pahad ghoomne jana hai", "Ladakh"]];
    const missed: string[] = [];
    for (const [words, want] of asked) {
      const near = await closest(real!, words, things.map((t, i) => p(String(i), t)), { items: 6, waitMs: 20_000 });
      if (!near.some((n) => n.passage.text.includes(want))) missed.push(words);
    }
    console.log("missed:", missed.join(" | ") || "none");
    expect(asked.length - missed.length).toBeGreaterThanOrEqual(20);
  }, 30_000);
});
