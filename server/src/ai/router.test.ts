import { describe, expect, it } from "vitest";
import type { Brain, BrainInput, BrainOutput } from "./brain.js";
import { fastPath } from "./fastpath.js";
import { RoutedBrain } from "./router.js";
import { claimsSave, conversation, hideWritten, overclaims, readReply } from "./receipts.js";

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

describe("a reply that only says it filed something", () => {
  const act = (title: string) => ({ tool: "save_item", input: { title } }) as unknown as BrainOutput["actions"][number];
  const fakeReply = 'I can read two covers.\n\n[filed: list_item "Dune [1965]", list_item "What If?"]';

  it("goes to Sonnet, which saves for real", async () => {
    const haiku = fake("haiku", { reply: fakeReply });
    const sonnet = fake("sonnet", { reply: null, actions: [act("Dune"), act("What If?")] });
    let resets = 0;
    const r = await new RoutedBrain({ fast: haiku.brain, smart: sonnet.brain }).process(at("these too", { stream: { onText() {}, onReset() { resets++; } } }));
    expect(r.actions).toHaveLength(2);
    expect(r.reply).toBeNull();
    expect(resets).toBe(1);
  });

  it("never claims a save that didn't happen, even if Sonnet does it too", async () => {
    const r = await new RoutedBrain({ fast: fake("haiku", { reply: fakeReply }).brain, smart: fake("sonnet", { reply: fakeReply }).brain }).process(at("these too"));
    expect(r.reply).toBe("I didn't manage to save that. Please send it again.");
  });

  it("drops the written line and keeps the rest when the saves are real", async () => {
    const sonnet = fake("sonnet");
    const r = await new RoutedBrain({ fast: fake("haiku", { reply: fakeReply, actions: [act("Dune"), act("What If?")] }).brain, smart: sonnet.brain }).process(at("these too"));
    expect(r.reply).toBe("I can read two covers.");
    expect(sonnet.calls).toHaveLength(0);
  });
});

describe("a save claimed in ordinary words", () => {
  it("is spotted, and offers and plain talk are not", () => {
    for (const s of [
      "I've already added those to your read list in the last step, so nothing new to file.", "Saved for next Saturday, 9 January.",
      "Reminder set for 6:00 p.m. today.", "I\u2019ll add them to your read list.", "Got it. I'll remove the home lowers.",
      "The puzzle book is Cain's Jawbone, now on your read list.", "Done, added.", "I've logged your lunch from when you told me earlier.", "Read list mein add kar diya.",
    ]) expect(claimsSave(s), s).toBe(true);
    for (const s of [
      "Tell me the titles and I'll add them once you do.", "Want me to add it?", "I'll save it if you like.", "Sounds like a good day.",
      "You added that last week.", "Review kal 11 baje hai.", "I haven't added it again.", "Milk and eggs are on your list.",
      "Put the rice in a pot with two cups of water.", "Set aside an hour for it.", null,
    ]) expect(claimsSave(s), String(s)).toBe(false);
  });

  it("goes to Sonnet when nothing backs it", async () => {
    const sonnet = fake("sonnet", { reply: null, actions: [{ tool: "save_item", input: { title: "Dune" } } as unknown as BrainOutput["actions"][number]] });
    const r = await new RoutedBrain({ fast: fake("haiku", { reply: "I've already added those." }).brain, smart: sonnet.brain }).process(at("these in my readlist"));
    expect(r.actions).toHaveLength(1);
  });
});

describe("reading a written-out save line", () => {
  it("keeps what follows a line with no closing bracket", () => {
    expect(readReply("Done!\n[filed: Dune\nWant The Hobbit too?").text).toBe("Done!\n\nWant The Hobbit too?");
  });

  it("stops at the end of its line, even with a bracket further down", () => {
    expect(readReply("[filed: Dune\nSee [this](https://x.in)").text).toBe("See [this](https://x.in)");
  });

  it("counts a title with its own quotes and commas once", () => {
    expect(readReply('[filed: list_item "The "Big, Bad" Wolf", todo "Call Aman"]').claimed).toHaveLength(2);
  });

  it("never shows the line while the reply streams, whatever the pieces", () => {
    const reply = 'Two [covers] here.\n\n[filed: list_item "Dune [1965]", list_item "What If?"]\nWant [more]? [f';
    for (const size of [1, 3, 7, 200]) {
      let seen = "";
      const s = hideWritten((d) => { seen += d; });
      for (let i = 0; i < reply.length; i += size) s.text(reply.slice(i, i + size));
      s.end();
      expect(seen).toBe("Two [covers] here.\n\n\nWant [more]? [f");
    }
  });

  it("counts things with or without quotes, and not the link", () => {
    expect(readReply("[filed: Dune, The Hobbit]").claimed).toHaveLength(2);
    expect(readReply('[filed: list_item "Me, Myself, I" to read, url https://x.in/a]').claimed).toHaveLength(1);
  });

  it("doesn't let another kind of action stand in for the save", () => {
    const { claimed } = readReply('[filed: list_item "Dune"]');
    expect(overclaims(claimed, [{ tool: "log_spend" }])).toBe(true);
    expect(overclaims(claimed, [{ tool: "find_place" }])).toBe(true);
    expect(overclaims(claimed, [{ tool: "save_item" }])).toBe(false);
  });
});

describe("earlier turns", () => {
  it("never show a save as something Magnus wrote", () => {
    const msgs = conversation([
      { said: "add Dune", answered: "", saved: ['list_item "Dune"'] },
      { said: "(a photo)", answered: "I'll add them.", unsaved: true },
    ], [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "x" } }, { type: "text", text: "these too" }]);
    expect(msgs.map((m) => m.role)).toEqual(["user", "user", "assistant", "user"]);
    expect(msgs[1]!.content).toBe('(App note: your tool calls for the message before this one saved list_item "Dune".)\n\n(a photo)');
    expect(msgs[2]!.content).toBe("I'll add them.");
    expect(msgs[3]!.content).toMatchObject([{ type: "image" }, { text: expect.stringContaining("nothing was saved") }, { text: "these too" }]);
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
