/**
 * One-off replay (approved by Saksham, $1 in all): does Magnus lose saves because he reads too much, or because
 * he answers without thinking? Nothing is saved anywhere. Logs are public: only counts and kinds, never words.
 * tsx replay.ts cases.jsonl <folder of main's server> --max-usd 0.4 --runs 2 --arms today,today-think,full,trim,trim-think
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { Brain, BrainInput, BrainOutput } from "../../ai/brain.js";
import { ClaudeBrain } from "../../ai/claude.js";
import { RoutedBrain } from "../../ai/router.js";
import { doubt } from "../../ai/report.js";
import { trimmed } from "../../ai/reading.js";
import { claimsSave, overclaims, readReply } from "../../ai/receipts.js";
import { STARTERS } from "../../domain/lists.js";
import { LISTS } from "../../domain/types.js";
import { actionKind, score } from "../evalRouter.js";

const [file, mainDir, ...flags] = process.argv.slice(2);
const flag = (n: string, d: string) => (flags.includes(n) ? flags[flags.indexOf(n) + 1]! : d);
const maxUsd = Number(flag("--max-usd", "0")), runs = Number(flag("--runs", "1")), arms = flag("--arms", "today").split(",");
if (!(maxUsd > 0 && maxUsd <= 0.6)) throw new Error("--max-usd needs a number up to 0.6");

// Dearest rates that can apply: 5-minute cache writes at 1.25 times input.
const usd = (model: string | undefined, u: NonNullable<BrainOutput["usage"]>) => {
  const [i, o, r] = /haiku/.test(model ?? "") ? [0.1, 0.5, 0.01] : [2, 10, 0.2];
  return (u.input * i! + u.output * o! + u.cacheRead * r! + (u.cacheWrite ?? 0) * i! * 1.25) / 1e6;
};
let spent = 0, held = 0;
const WORST = { haiku: 0.013, sonnet: 0.24 };
class Full extends Error {}
const meter = (b: Brain, kind: "haiku" | "sonnet"): Brain => ({
  async process(input) {
    // Arms run side by side, so each call in flight keeps its worst price aside.
    if (spent + held + WORST[kind] > maxUsd) throw new Full();
    held += WORST[kind];
    let cost = WORST[kind];
    try {
      const out = await b.process(input);
      if (out.usage) cost = usd(out.model, out.usage);
      return out;
    } finally { held -= WORST[kind]; spent += cost; }
  },
});

const id = (n: number) => `0000${String(n).padStart(4, "0")}-0000-4000-8000-000000000000`;
const long = (s: string, n: number) => Array.from({ length: n }, () => s).join(" ");
// Made-up life, sized like the real one (about 25,000 tokens read per message with everything).
const world = (turns: { said: string; answered: string; saved?: string[] }[]): Partial<BrainInput> => ({
  context: {
    name: "Sam",
    turns: [
      { said: "what's on today?", answered: "A call at 11 and the report by evening. The morning is free, so start with the report." },
      { said: "add olive oil and rice", answered: "", saved: ['shopping "Olive oil"', 'shopping "Rice"'] },
      { said: "slept badly again", answered: "That's three nights. Keep the evening light and leave the phone outside tonight." },
      { said: "add Solaris to my watch list", answered: "", saved: ['list_item "Solaris"'] },
      ...turns,
    ],
    journal: Array.from({ length: 8 }, (_, i) => ({ day: `2026-12-${String(24 + (i % 7)).padStart(2, "0")}`, mood: 3, summary: "Worked on the quarterly report most of the day, then walked by the lake. Felt slow in the morning and better after the walk. Want to keep evenings free of screens and read more." })),
    moments: Array.from({ length: 5 }, (_, i) => ({ day: `2026-12-2${i + 4}`, text: "Coffee on the balcony while it rained, nobody else awake yet.", photos: i % 2 })),
    threads: Array.from({ length: 5 }, (_, i) => ({ title: ["Changing teams", "Moving flat", "Learning the cello", "Back pain", "Calling old friends"][i]!, kind: "worry", status: "open", days: 9 + i })),
    upcoming: Array.from({ length: 16 }, (_, i) => ({ when: `Sat 9 Jan, ${8 + (i % 12)}:00`, type: i % 3 ? "todo" : "event", title: ["Renew library card", "Dentist check-up", "Send the quarterly report", "Order printer ink"][i % 4]! })),
    phone: ["On the phone's calendar:", ...Array.from({ length: 14 }, (_, i) => `- Mon 4 Jan, ${9 + (i % 9)}:00 to ${10 + (i % 9)}:00 · Team sync ${i + 1}`)],
    goals: Array.from({ length: 6 }, (_, i) => ({
      id: id(900 + i), pillar: ["health", "wealth", "wisdom", "joy", "wisdom", "health"][i]!, title: ["Run a half marathon", "Save six months of expenses", "Speak better Spanish", "Record four songs", "Write a short play", "Cook at home five days a week"][i]!,
      status: i < 2 ? "focus" : "active", why: "it has been put off for three years and this is the season for it", measure: "weekly count and a finished result by June",
      steps: ["Pick the two days for this week", "Ask Nina which one she used", "Set up the first session", "Write down where it stands"], path: `locked in: milestone 1 of 4, by 31 Jan. ${long("Today's step: one short session. Small version: five minutes.", 2)}`,
    })),
    review: { run_on: "2027-01-01", text: long("Running moved twice this week and Spanish not at all. The report ate the evenings. Pick one evening for Spanish and keep it small.", 15) },
    northStar: "Finish what I start", bringUps: [{ person: "Nina", title: "Ask about the cello teacher" }, { person: "Omar", title: "Return the drill" }],
    profile: [], health: `Health, last 7 days:\n${long("Sleep 6 h 10 min, steps 7,400, one workout, weight steady.", 7)}`,
  } as unknown as BrainInput["context"],
  money: ["Money this month (2027-01, day 2 of 31): spent ₹4,300; usual month ₹62,000; floor (essentials) ₹38,000; pace normal; safe to spend this week ₹9,500.", "Recent spends (id | date | amount | place | why), for edit_spend:",
    ...Array.from({ length: 10 }, (_, i) => `${id(700 + i)} | 2027-01-01 | ₹${310 + i * 40} | Corner shop | -`)].join("\n"),
  rhythm: `Their normal week:\n${Array.from({ length: 12 }, (_, i) => `[${id(600 + i)}] ${["Run", "Spanish", "Work", "Read"][i % 4]} · ${["morning", "evening", "1 pm to 9 pm", "night"][i % 4]} · Mon to Fri · done 3 of the last 12`).join("\n")}\nRoom left: Mon 2 h, Tue 1 h, Wed 3 h, Thu 1 h, Fri 2 h, Sat 6 h, Sun 7 h.`,
  places: { lines: Array.from({ length: 12 }, (_, i) => `${id(500 + i)} | ${["Home", "Office", "Lake gate", "Cello shop"][i % 4]} ${i} | pin | 12 Lake Road | - | 3 km | 20 Dec`), canSearch: true, here: false },
  learn: { trips: ["Lisbon | March 2027 | Nina | stay near the river | 2 to do"] },
  goals: true, load: { open: 42, today: 6, slipped: 9, nudge: false }, mood: null,
});

type Msg = { name: string; text: string; expect: { kind: string; list?: string }[]; images?: boolean; turns?: { said: string; answered: string; saved?: string[] }[]; open?: BrainInput["openItems"]; people?: NonNullable<BrainInput["organize"]>["people"]; related?: NonNullable<BrainInput["organize"]>["related"]; via?: "text" | "voice" };
const books = (n: number) => Array.from({ length: n }, () => ({ kind: "list_item", list: "read" }));
// Made up, in the shape of the messages that lost their saves on 2 January.
const made: Msg[] = [
  { name: "photo of 7 books", text: "Add these to my read list", images: true, expect: books(7) },
  { name: "photo of 7 books, follow-up", text: "And these", images: true, expect: books(7), turns: [{ said: "Add these books to my read list\n(photo)", answered: "", saved: ['list_item "Persuasion"', 'list_item "Ulysses"'] }] },
  { name: "10 books typed", text: "Add to read: Persuasion, Ulysses, Hard Times, The Trial, Candide, Silas Marner, The Jungle, Dubliners, Nostromo, Germinal", expect: books(10) },
  { name: "accepts two steps", text: "yes add those", expect: [{ kind: "todo" }, { kind: "todo" }], turns: [{ said: "I keep putting off the play", answered: "Two small steps would get it moving: write one page of the first scene on Sunday, and ask Nina to read it on Tuesday. Want me to add them?" }] },
];
const picked = [4, 11, 13, 16, 26, 32, 39, 45, 50, 57, 65, 75];
const all = readFileSync(file!, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Msg);
const only = flag("--only", "");
const msgs: Msg[] = [...made, ...picked.map((k) => ({ ...all[k - 1]!, name: `saved message ${k}` }))].filter((_, i) => !only || only.split(",").includes(String(i)));

const shelf = readFileSync(new URL("./shelf.jpg", import.meta.url)).toString("base64");
const starters = LISTS.map((slug) => ({ slug, name: STARTERS[slug].name, description: STARTERS[slug].description }));
const input = (m: Msg): BrainInput => ({
  text: m.text, images: m.images ? [{ mediaType: "image/jpeg", base64: shelf }] : [], sharedUrl: null, sharedApp: null,
  now: "Saturday 2 January 2027, 1:07 PM", today: "2027-01-02", timeZone: "Asia/Kolkata", activeMode: null,
  openItems: [...(m.open ?? []), ...Array.from({ length: 6 }, (_, i) => ({ id: id(800 + i), type: "todo", list: null, status: "active", title: ["Order printer ink", "Return the drill", "Book cello lesson"][i % 3]! }))],
  poemSeeds: [], via: m.via ?? "text", ...world(m.turns ?? []),
  organize: { lists: starters, canCreateLists: true, people: m.people ?? [], lessons: [], related: m.related ?? [] },
});

const main = (await import(pathToFileURL(`${mainDir}/src/ai/claude.ts`).href)) as { ClaudeBrain: typeof ClaudeBrain };
const make = (C: typeof ClaudeBrain, kind: "haiku" | "sonnet", thinking?: "off" | "adaptive") =>
  meter(new C({ model: kind === "haiku" ? "claude-haiku-5-5" : "claude-sonnet-5-5", effort: "low", ...(thinking ? { thinking } : {}), cacheTtl: "5m" }), kind);
const mainDoubt = (o: BrainOutput) => (o.refused ? "refused" : o.invalid ? "invalid" : !o.actions.length && !o.reply ? "empty" : overclaims(readReply(o.reply).claimed, o.actions) ? "written" : null);
const arm: Record<string, { brain: Brain; trim?: boolean; caught: (o: BrainOutput, i: BrainInput) => string | null }> = {
  today: { brain: make(main.ClaudeBrain, "haiku", "off"), caught: mainDoubt },
  "today-think": { brain: make(main.ClaudeBrain, "haiku", "adaptive"), caught: mainDoubt },
  full: { brain: make(ClaudeBrain, "haiku", "off"), caught: doubt },
  trim: { brain: make(ClaudeBrain, "haiku", "off"), trim: true, caught: doubt },
  "trim-think": { brain: make(ClaudeBrain, "haiku", "adaptive"), trim: true, caught: doubt },
  router: { brain: new RoutedBrain({ fast: make(ClaudeBrain, "haiku", "off"), smart: make(ClaudeBrain, "sonnet") }), caught: (o) => o.check?.left ?? null },
};

const sum: Record<string, { n: number; exact: number; wanted: number; right: number; lost: number; silent: number; falseAlarm: number; noise: number; noReport: number; says: number; read: number; ms: number; usd: number; err: number }> = {};
try {
  await Promise.all(arms.map(async (a) => { for (let r = 0; r < runs; r++) for (const m of msgs) {
    const t = (sum[a] ??= { n: 0, exact: 0, wanted: 0, right: 0, lost: 0, silent: 0, falseAlarm: 0, noise: 0, noReport: 0, says: 0, read: 0, ms: 0, usd: 0, err: 0 });
    const full = input(m), at = Date.now();
    let out: BrainOutput;
    try { out = await arm[a]!.brain.process(arm[a]!.trim ? trimmed(full) : full); }
    catch (e) { if (e instanceof Full) throw e; t.err++; console.log(`${a} | ${m.name} | error ${(e as { status?: number }).status ?? (e as Error).name}`); continue; }
    const did = out.actions.map(actionKind);
    const s = score(m.expect, did), wanted = m.expect.filter((e) => e.kind !== "talk").length;
    const lost = Math.max(0, wanted - did.filter((d) => !["journal", "find_place", "hint"].includes(d.kind)).length);
    const why = arm[a]!.caught(out, full);
    t.n++; t.wanted += wanted; t.right += s.right; t.noise += s.extra; t.lost += lost;
    if (s.exact) t.exact++;
    if (lost && !why) t.silent++;
    if (!lost && why) t.falseAlarm++;
    if (!out.report) t.noReport++;
    if (claimsSave(out.reply)) t.says++;
    const read = out.usage ? out.usage.input + out.usage.cacheRead + (out.usage.cacheWrite ?? 0) : 0;
    t.read += read; t.ms += Date.now() - at; t.usd += out.usage ? usd(out.model, out.usage) : 0;
    console.log(`${a} | ${m.name} | ${s.exact ? "ok" : "MISS"} | want ${m.expect.map((x) => x.kind).join(",")} | did ${did.map((x) => x.kind).join(",") || "-"} | report ${out.report ? `${out.report.outcome} ${out.report.things}` : "-"} | check ${why ?? "-"}${out.check ? ` (first: ${out.check.why})` : ""} | says saved ${claimsSave(out.reply)} | read ${read} | problems ${(out.problems ?? []).join("; ") || "-"} | out ${out.usage?.output} | ${Date.now() - at} ms`);
  } }));
} catch (e) { if (!(e instanceof Full)) throw e; console.log(`Stopped at the $${maxUsd} limit.`); }
for (const [a, t] of Object.entries(sum)) {
  console.log(`== ${a}: ${t.n} answers, all right ${t.exact}, things ${t.right}/${t.wanted}, lost ${t.lost}, lost unnoticed in ${t.silent}, false alarms ${t.falseAlarm}, extra ${t.noise}, no report ${t.noReport}, words say saved ${t.says}, read ${Math.round(t.read / Math.max(1, t.n))}, ${Math.round(t.ms / Math.max(1, t.n))} ms, $${t.usd.toFixed(4)}, errors ${t.err}`);
}
console.log(`Spent $${spent.toFixed(4)}`);
