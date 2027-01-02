import { describe, expect, it } from "vitest";
import type { Brain, BrainInput, BrainOutput } from "./brain.js";
import { packsFor, trimmed } from "./reading.js";
import { doubt, type Report } from "./report.js";
import { RoutedBrain } from "./router.js";

const base: BrainInput = {
  text: null, images: [], sharedUrl: null, sharedApp: null, now: "Thu 3 Dec 2026, 09:00", today: "2026-12-03",
  timeZone: "Asia/Kolkata", activeMode: null, openItems: [], poemSeeds: [],
};
const at = (text: string, extra: Partial<BrainInput> = {}): BrainInput => ({ ...base, text, ...extra });
type Action = BrainOutput["actions"][number];
const act = (title: string) => ({ tool: "save_item", input: { title } }) as unknown as Action;
const change = (item_id: string) => ({ tool: "update_item", input: { item_id, action: "done" } }) as unknown as Action;
const out = (o: Partial<BrainOutput>): BrainOutput => ({ actions: [], reply: null, invalid: 0, ...o });
const report = (outcome: Report["outcome"], things: number): Report => ({ outcome, things });

describe("checking what Magnus says he did", () => {
  it("catches fewer saves than things asked for, whatever the words", () => {
    expect(doubt(out({ reply: "Lovely shelf!", report: report("saved", 7), actions: [act("Emma")] }))).toBe("short");
    expect(doubt(out({ reply: "Lovely shelf!", report: report("answered", 7) }))).toBe("short");
    expect(doubt(out({ report: report("saved", 0) }))).toBe("short");
    expect(doubt(out({ report: report("saved", 2), actions: [act("Emma"), act("Kim")] }))).toBeNull();
  });

  it("lets one thing counted as two pass when the message holds only one", () => {
    const o = out({ report: report("saved", 2), actions: [act("Sapiens")] });
    expect(doubt(o, at("read 30 pages of Sapiens"))).toBeNull();
    expect(doubt(o, at("Sapiens and Kim to my shelf"))).toBe("short");
  });

  it("lets talk, and a question before saving, through", () => {
    expect(doubt(out({ reply: "Sounds like a long day.", report: report("answered", 0) }))).toBeNull();
    expect(doubt(out({ reply: "Which Aman?", report: report("question", 1) }))).toBeNull();
  });

  it("doesn't count a map search as the save", () => {
    const search = { tool: "find_place", input: { query: "dentist", near: null, for_item: null } } as Action;
    expect(doubt(out({ reply: "Pick one.", report: report("saved", 1), actions: [search] }))).toBe("short");
  });

  it("asks again when he needed something he wasn't given, or changed an item he wasn't shown", () => {
    expect(doubt(out({ reply: "x", report: report("need_more", 0) }))).toBe("need_more");
    const shown = at("done", { openItems: [{ id: "a1", type: "todo", list: null, status: "active", title: "Call" }] });
    expect(doubt(out({ actions: [change("a1")] }), shown)).toBeNull();
    expect(doubt(out({ actions: [change("zz")] }), shown)).toBe("unknown_id");
  });

  it("falls back to the wording when there is no report", () => {
    expect(doubt(out({ reply: "I've added those." }))).toBe("claimed");
    expect(doubt(out({ reply: "Nice one." }))).toBeNull();
    expect(doubt(out({ reply: "Saving money is easier with a monthly budget." }))).toBeNull();
    expect(doubt(out({ reply: "Adding it now." }))).toBe("claimed");
    expect(doubt(out({ reply: "Adding Emma to your Read list." }))).toBe("claimed");
  });

  it("looks again when the report is missing and something may be forgotten", () => {
    expect(doubt(out({ actions: [act("Emma")] }), at("add Emma and Kim to my shelf"))).toBe("no_report");
    expect(doubt(out({ actions: [act("Emma")] }), at("add Emma"))).toBeNull();
    expect(doubt(out({ reply: "Long day." }), at("work was long and the train was late"))).toBeNull();
  });
});

describe("a failed check", () => {
  const brain = (answer: BrainOutput) => { const seen: BrainInput[] = []; return { seen, b: { async process(i: BrainInput) { seen.push(i); return answer; } } as Brain }; };

  it("goes to Sonnet once, with everything to read, and keeps why", async () => {
    const fast = brain(out({ reply: "All in!", report: report("saved", 2), actions: [act("Emma")] }));
    const smart = brain(out({ report: report("saved", 2), actions: [act("Emma"), act("Kim")] }));
    const r = await new RoutedBrain({ fast: fast.b, smart: smart.b }).process(at("put both on my shelf", { money: "Money this month" }));
    expect(r.actions).toHaveLength(2);
    expect(r.check).toEqual({ why: "short", retried: true, left: null });
    expect(fast.seen[0]!.money).toBeNull();
    expect(smart.seen[0]!.packs).toBeUndefined();
    expect(smart.seen[0]!.money).toBe("Money this month");
  });

  it("says what is still wrong after the second try", async () => {
    const never = brain(out({ reply: "Done", report: report("saved", 3) }));
    const r = await new RoutedBrain({ fast: never.b, smart: never.b }).process(at("put these on my shelf"));
    expect(r.check).toEqual({ why: "short", retried: true, left: "short" });
    expect(never.seen).toHaveLength(2);
  });
});

describe("what Magnus reads", () => {
  const has = (text: string, extra?: Partial<BrainInput>) => [...packsFor(at(text, extra))];

  it("adds a pack only when the words touch it", () => {
    expect(has("remind me to renew my passport")).toEqual([]);
    expect(has("450 lunch with Rohan")).toContain("money");
    expect(has("where did I park?")).toContain("places");
    expect(has("roz subah gym karna hai")).toContain("routines");
    expect(has("I'm anxious about the review")).toContain("life");
    expect(has("down with fever, off till Sunday")).toContain("modes");
    const organize = { people: [{ name: "Ali", aliases: [] }] } as unknown as BrainInput["organize"];
    expect(has("I really need to buy milk", { organize })).not.toContain("people");
    expect(has("buy Ali's gift", { organize })).toContain("people");
  });

  it("reads a short answer with the turn before it", () => {
    const turns = [{ said: "petrol 1200 rupees", answered: "Was that for the car or the bike?" }];
    expect(has("the bike", { context: { turns, goals: [] } as unknown as BrainInput["context"] })).toContain("money");
  });

  it("knows people by the names they go by", () => {
    const organize = { lists: [], canCreateLists: true, people: [{ name: "Nina", aliases: ["Nini"], relation: null, tastes: null }], lessons: [], related: [] };
    expect(has("add Solaris for Nini", { organize })).toContain("people");
  });

  it("keeps goal titles and ids, and leaves the rest out", () => {
    const context = {
      turns: [], journal: [{ day: "2026-12-01", summary: "long day", mood: 3 }], threads: [], upcoming: [], northStar: "x", profile: [],
      goals: [{ id: "g1", pillar: "joy", title: "Learn cello", status: "focus", why: "always wanted to", steps: ["Book a lesson"] }],
      review: { run_on: "2026-12-01", text: "Nothing moved" },
    } as unknown as BrainInput["context"];
    const t = trimmed(at("remind me to renew my passport", { context, money: "m", rhythm: "r" }));
    expect(t.context!.goals).toEqual([{ id: "g1", pillar: "joy", title: "Learn cello", status: "focus" }]);
    expect([t.context!.journal, t.context!.review, t.money, t.rhythm]).toEqual([[], null, null, null]);
    expect(trimmed(at("how is the cello going", { context })).context!.review).toBeTruthy();
  });
});

describe("the index of everything stored", () => {
  const index = { things: [{ id: "t1", type: "list_item", list: "food", status: "active", title: "Toscano" }], chat: ["2026-12-01: tried the new cafe"] };
  const organize = { lists: [], canCreateLists: true, people: [], lessons: [], related: [] };
  it("is read for questions and for things the word search missed, not for plain filing", () => {
    expect(trimmed(at("woh Italian jagah ka naam kya tha?", { index, organize })).index!.things).toHaveLength(1);
    expect(trimmed(at("we tried that Italian place", { index, organize })).index).toBeTruthy();
    expect(trimmed(at("remind me to renew my passport", { index, organize })).index).toBeNull();
  });
  it("lists titles with ids", async () => {
    const { describeIndex } = await import("./claude.js");
    expect(describeIndex(index).join("\n")).toContain("- food, active: Toscano [t1]");
  });
});
