import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JournalInput, Journaler, Structured } from "../ai/journal.js";
import { RoutedJournaler } from "../ai/journal.js";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import {
  createEntry, deleteEntry, editEntry, keywordsOf, listThreads, mergeThreads, nextReflection, patterns, reactReflection,
  reopenThread, solveThread, weeklyReflection,
} from "./journal.js";

// Made-up entries only: no real journal text in tests.
const base: Structured = {
  mood: "okay", energy: "steady", feelings: [], themes: [], wins: [], struggles: [], gratitude: [], people: [],
  summary: "A day", reply: "Noted.", threads: [],
};

let db: Db;
let next: (i: JournalInput) => Partial<Structured>;
let seen: JournalInput[];
const journaler: Journaler = {
  async structure(i) { seen.push(i); return { structured: { ...base, ...next(i) }, model: "test" }; },
  async weeklyNote() { return "Gym days were your best days."; },
};
let clock = new Date("2026-08-01T10:00:00Z");
const deps = () => ({ db, journaler, transcriber: null, timeZone: "Asia/Kolkata", now: () => clock });
let n = 0;
const write = (text: string, at?: string) =>
  createEntry(deps(), { clientId: `client-${++n}-xxxx`, kind: "text", text, capturedAt: at ?? clock.toISOString() });

beforeEach(async () => { db = await createTestDb(); seen = []; n = 0; clock = new Date("2026-08-01T10:00:00Z"); });
afterEach(async () => { await db.close(); });

describe("journal", () => {
  it("keeps the words, structures the entry and starts a thread", async () => {
    next = () => ({
      mood: "low", themes: ["Home"], struggles: ["deposit stuck"],
      threads: [{ match_id: null, title: "flat deposit", kind: "problem", feeling: "low", quote: "deposit abhi tak nahi aaya", looks_solved: false }],
    });
    const v = await write("deposit abhi tak nahi aaya, bahut pareshaan hoon");
    expect(v.entry.original_text).toBe("deposit abhi tak nahi aaya, bahut pareshaan hoon");
    expect(v.entry.mood).toBe(-1);
    expect(v.entry.themes).toEqual(["home"]);
    expect(v.threads).toEqual([expect.objectContaining({ title: "flat deposit", isNew: true })]);
    expect(v.recall).toBeNull();
  });

  it("is idempotent on clientId", async () => {
    next = () => ({ mood: "good" });
    const a = await createEntry(deps(), { clientId: "same-client-id", kind: "text", text: "good day" });
    const b = await createEntry(deps(), { clientId: "same-client-id", kind: "text", text: "good day" });
    expect(b.entry.id).toBe(a.entry.id);
    expect(seen).toHaveLength(1);
  });

  it("finds candidate threads by shared words, suggests solved, and recalls it later (this will pass)", async () => {
    next = () => ({
      mood: "very_low",
      threads: [{ match_id: null, title: "flat deposit", kind: "problem", feeling: "very_low", quote: "deposit stuck again", looks_solved: false }],
    });
    await write("landlord deposit stuck again");

    clock = new Date("2026-08-22T10:00:00Z");
    next = (i) => ({
      mood: "great", wins: ["deposit came"],
      threads: [{ match_id: i.candidates[0].id, title: "flat deposit", kind: "problem", feeling: "great", quote: "deposit finally came", looks_solved: true }],
    });
    const solvedEntry = await write("deposit finally came!");
    expect(seen[1].candidates[0].title).toBe("flat deposit");
    expect(solvedEntry.solvedSuggestions).toHaveLength(1);
    const threadId = solvedEntry.solvedSuggestions[0].id;
    const after = await solveThread(db, threadId, "2026-08-22", "Asia/Kolkata", solvedEntry.entry.id);
    expect(after!.thread.status).toBe("solved");
    expect(after!.thread.days).toBe(21);

    // A morning win card the next day, then nothing more for 12 hours after dismissing it.
    expect(await nextReflection(db, new Date("2026-08-22T12:00:00Z"))).toBeNull();
    const win = await nextReflection(db, new Date("2026-08-23T03:00:00Z"));
    expect(win?.kind).toBe("solved_win");
    await reactReflection(db, win!.id, "helpful");

    clock = new Date("2026-11-10T10:00:00Z");
    next = () => ({
      mood: "low",
      threads: [{ match_id: null, title: "visa delay", kind: "worry", feeling: "very_low", quote: "visa stuck", looks_solved: false }],
    });
    const low = await write("visa stuck, feeling down");
    expect(low.recall?.title).toBe("flat deposit");
    expect(low.recall?.text).toContain("21 days");
    expect(low.recall?.quote).toBe("deposit stuck again");
  });

  it("undo removes the entry and the threads it started", async () => {
    next = () => ({ threads: [{ match_id: null, title: "sleep", kind: "problem", feeling: "low", quote: null, looks_solved: false }] });
    const v = await write("couldn't sleep");
    expect(await listThreads(db, "2026-08-01")).toHaveLength(1);
    expect(await deleteEntry(db, v.entry.id)).toBe(true);
    expect(await listThreads(db, "2026-08-01")).toHaveLength(0);
  });

  it("edits, merges, reopens, patterns and the weekly note", async () => {
    next = () => ({ mood: "good", themes: ["gym"], threads: [{ match_id: null, title: "knee pain", kind: "problem", feeling: "low", quote: null, looks_solved: false }] });
    const a = await write("gym day");
    next = () => ({ mood: "good", themes: ["gym"], threads: [{ match_id: null, title: "knee", kind: "problem", feeling: "low", quote: null, looks_solved: false }] });
    clock = new Date("2026-08-02T10:00:00Z");
    const b = await write("gym again");
    clock = new Date("2026-08-03T10:00:00Z");
    next = () => ({ mood: "low", themes: ["work"] });
    await write("long work day");

    const edited = await editEntry(db, a.entry.id, { mood: 2, themes: ["Gym", "Friends"] });
    expect(edited?.themes).toEqual(["gym", "friends"]);

    const merged = await mergeThreads(db, b.threads[0].id, a.threads[0].id, "2026-08-03");
    expect(merged!.mentions).toHaveLength(2);
    expect(await listThreads(db, "2026-08-03")).toHaveLength(1);

    await solveThread(db, a.threads[0].id, "2026-08-03", "Asia/Kolkata");
    const reopened = await reopenThread(db, a.threads[0].id, "2026-08-03");
    expect(reopened!.thread.status).toBe("open");

    const p = await patterns(db, "2026-08-03");
    expect(p.days).toHaveLength(3);
    expect(p.best[0].theme).toBe("gym");

    expect(await weeklyReflection(db, journaler, "2026-08-03")).toBe(true);
    expect((await patterns(db, "2026-08-03")).weekly?.text).toContain("Gym");
  });

  it("a one-tap mood is an entry with no AI call", async () => {
    const v = await createEntry(deps(), { clientId: "mood-tap-0001", kind: "mood", mood: 1 });
    expect(v.entry.mood).toBe(1);
    expect(seen).toHaveLength(0);
  });

  it("keeps the entry when structuring fails, and retries on the same clientId", async () => {
    const failing: Journaler = { async structure() { throw new Error("down"); } };
    const first = await createEntry({ ...deps(), journaler: failing }, { clientId: "retry-client", kind: "text", text: "kuch bhi" });
    expect(first.entry.status).toBe("failed");
    expect(first.entry.original_text).toBe("kuch bhi");
    next = () => ({ mood: "okay" });
    const second = await createEntry(deps(), { clientId: "retry-client", kind: "text", text: "kuch bhi" });
    expect(second.entry.status).toBe("structured");
  });

  it("keywords keep Hindi and Urdu script and drop filler", () => {
    expect(keywordsOf("Papa ki tabiyat theek nahi hai", "वीज़ा अटका")).toEqual(["papa", "tabiyat", "theek", "वीज़ा", "अटका"]);
  });

  it("routes to the smart tier when Haiku fails or the entry is long", async () => {
    const calls: string[] = [];
    const tier = (name: string, ok: boolean): Journaler => ({
      async structure() { calls.push(name); return ok ? { structured: base } : { structured: null, invalid: true }; },
    });
    await new RoutedJournaler({ fast: tier("fast", false), smart: tier("smart", true) })
      .structure({ text: "short", today: "2026-08-01", now: "", candidates: [] });
    expect(calls).toEqual(["fast", "smart"]);
    calls.length = 0;
    await new RoutedJournaler({ fast: tier("fast", true), smart: tier("smart", true) })
      .structure({ text: "x".repeat(4000), today: "2026-08-01", now: "", candidates: [] });
    expect(calls).toEqual(["smart"]);
  });
});
