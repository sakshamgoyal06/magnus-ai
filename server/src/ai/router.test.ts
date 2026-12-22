import { describe, expect, it } from "vitest";
import type { Brain, BrainInput, BrainOutput } from "./brain.js";
import { fastPath } from "./fastpath.js";
import { RoutedBrain } from "./router.js";

const base: BrainInput = {
  text: null, images: [], sharedUrl: null, sharedApp: null, now: "Thu 3 Dec 2026, 09:00", today: "2026-12-03",
  timeZone: "Asia/Kolkata", activeMode: null, openItems: [], poemSeeds: [],
};
const at = (text: string, extra: Partial<BrainInput> = {}) => ({ ...base, text, ...extra });

function fake(name: string, out: Partial<BrainOutput> = {}) {
  const calls: string[] = [];
  const brain: Brain = { async process(i) { calls.push(i.text ?? ""); return { actions: [], reply: "ok", invalid: 0, model: name, ...out }; } };
  return { brain, calls };
}

describe("fast path (no model call)", () => {
  it("files plain list adds", () => {
    const r = fastPath(at("add Past Lives to watch"))!;
    expect(r.model).toBe("code");
    expect(r.actions[0]).toMatchObject({ tool: "save_item", input: { type: "list_item", list: "watch", title: "Past Lives", pillar: "joy" } });
    expect(fastPath(at("put Atomic Habits in my reading list"))!.actions[0]!.input).toMatchObject({ list: "read", title: "Atomic Habits", pillar: "wisdom" });
    expect(fastPath(at("songs: Kesariya"))!.actions[0]!.input).toMatchObject({ list: "songs", title: "Kesariya" });
    expect(fastPath(at("add a habit tracker app to ideas"))!.actions[0]!.input).toMatchObject({ type: "idea", list: "ideas" });
  });

  it("splits a shopping line", () => {
    const r = fastPath(at("buy milk, eggs aur atta"))!;
    expect(r.actions.map((a) => a.tool === "save_item" && a.input.title)).toEqual(["milk", "eggs", "atta"]);
    expect(r.actions.every((a) => a.tool === "save_item" && a.input.type === "shopping" && a.input.group === "shopping")).toBe(true);
  });

  it("leaves anything with time, people, status or media to the model", () => {
    for (const s of [
      "remind me to pay rent tomorrow", "add Dune to watch with wife", "kal 6 baje gym", "buy gift for mom",
      "finished Past Lives, loved it", "add Past Lives to watch tonight", "Reading Atomic Habits, page 120",
      "mummy ko call karna", "sick till Sunday",
    ]) expect(fastPath(at(s)), s).toBeNull();
    expect(fastPath(at("add Dune to watch", { sharedUrl: "https://youtu.be/x" }))).toBeNull();
    expect(fastPath(at("add Dune to watch", { images: [{ mediaType: "image/jpeg", base64: "x" }] }))).toBeNull();
  });
});

describe("router", () => {
  it("uses no model for simple adds, Haiku for normal captures", async () => {
    const fast = fake("claude-haiku-5-5"); const smart = fake("claude-sonnet-5-5");
    const r = new RoutedBrain({ fast: fast.brain, smart: smart.brain });
    expect((await r.process(at("add Past Lives to watch"))).model).toBe("code");
    expect((await r.process(at("remind me to pay rent on the 5th"))).model).toBe("claude-haiku-5-5");
    expect(smart.calls).toHaveLength(0);
  });

  it("sends long brain dumps and multi-photo captures to Sonnet", async () => {
    const fast = fake("claude-haiku-5-5"); const smart = fake("claude-sonnet-5-5");
    const r = new RoutedBrain({ fast: fast.brain, smart: smart.brain });
    expect((await r.process(at("x ".repeat(400)))).model).toBe("claude-sonnet-5-5");
    const img = { mediaType: "image/jpeg" as const, base64: "x" };
    expect((await r.process(at("what's this", { images: [img, img] }))).model).toBe("claude-sonnet-5-5");
    expect(fast.calls).toHaveLength(0);
  });

  it("escalates to Sonnet when Haiku's tool calls don't validate or it declines", async () => {
    const smart = fake("claude-sonnet-5-5");
    const bad = fake("claude-haiku-5-5", { invalid: 1, usage: { input: 10, output: 5, cacheRead: 0 } });
    const out = await new RoutedBrain({ fast: bad.brain, smart: smart.brain }).process(at("remind me tomorrow"));
    expect(out.model).toBe("claude-sonnet-5-5");
    const refused = fake("claude-haiku-5-5", { refused: true });
    expect((await new RoutedBrain({ fast: refused.brain, smart: smart.brain }).process(at("x"))).model).toBe("claude-sonnet-5-5");
    const silent = fake("claude-haiku-5-5", { reply: null });
    expect((await new RoutedBrain({ fast: silent.brain, smart: smart.brain }).process(at("kya karun yaar"))).model).toBe("claude-sonnet-5-5");
  });
});

describe("multi-ask and long voice go to Sonnet", () => {
  it("counts separate asks", async () => {
    const { countAsks } = await import("./router.js");
    expect(countAsks("remind me to optimise my CV and send it to Divyani by 9 then give me a reminder at 7")).toBeGreaterThanOrEqual(2);
    expect(countAsks("kal subah 9 baje mummy ko call karna hai, aur Oppenheimer dekhni hai weekend pe")).toBeGreaterThanOrEqual(2);
    expect(countAsks("remind me to pay rent on the 5th")).toBe(1);
    expect(countAsks("get chiku's lens and also charger cable for Chiku")).toBe(1);
    expect(countAsks("I just woke up")).toBe(0);
    expect(countAsks("remind me at 2:00 p.m. to call Aman")).toBe(1);
  });

  it("routes by asks and voice length", async () => {
    const fast = fake("claude-haiku-5-5"); const smart = fake("claude-sonnet-5-5");
    const r = new RoutedBrain({ fast: fast.brain, smart: smart.brain });
    expect((await r.process(at("remind me to call the CA tomorrow and also book the train tickets for Jaipur"))).model).toBe("claude-sonnet-5-5");
    expect((await r.process(at("remind me to call the CA tomorrow"))).model).toBe("claude-haiku-5-5");
    const long = "so today I was thinking about the house and the light in the bathroom is still not working and I keep forgetting it ".repeat(3);
    expect((await r.process(at(long, { via: "voice" }))).model).toBe("claude-sonnet-5-5");
  });
});

describe("task dumps get talked through", () => {
  it("spots a list of things to do, not a single ask or a shopping line", async () => {
    const { isTaskDump, needsSmart } = await import("./router.js");
    const dump = "I need to go to the gym. Then finish the quarterly report at work. Need to fix the sink.\n" +
      "I have to pick up the car from service today. Need to pack for the trip. And then practice for the interview.";
    expect(isTaskDump({ text: dump, sharedUrl: null })).toBe(true);
    expect(needsSmart(at(dump))).toBe("dump");
    expect(isTaskDump({ text: "remind me to call the CA tomorrow and also book the train tickets", sharedUrl: null })).toBe(false);
    expect(isTaskDump({ text: "buy milk, eggs, bread, butter and onions", sharedUrl: null })).toBe(false);
    expect(isTaskDump({ text: dump, sharedUrl: "https://example.com" })).toBe(false);
  });
});

describe("fast path leaves two-in-one adds to the model", () => {
  it("never files only the first of two titles", () => {
    for (const s of [
      "add no smoking and being Cyrus to my watch list", "add Jiyein Kyun to songs and Sapiens to my reading list",
      "watch: Dune, Past Lives", "add Kesariya aur Tum Hi Ho to songs", "add Dune & Arrival to watch",
    ]) expect(fastPath(at(s)), s).toBeNull();
    expect(fastPath(at("add Past Lives to watch"))).not.toBeNull();
  });
});
