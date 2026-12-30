/**
 * Score the capture router on a labelled set of real captures, before a router change ships.
 *
 *   ANTHROPIC_API_KEY=... npx tsx src/scripts/evalRouter.ts /path/to/cases.jsonl [--fast | --smart] [--only id1,id2] [--core] [--quiet] [--min 90] [--max-usd 0.30]
 *
 * By default each case goes through the real router (code fast path, Haiku, Sonnet for multi-ask and
 * long voice), as captures do. --fast forces Haiku for every case, --smart forces Sonnet.
 *
 * --quiet prints no case ids, words or replies (for CI logs, which are public on a public repository).
 * --min N exits with an error when "things right" is below N percent.
 *
 * --core runs only the CORE lines, about a quarter of the set with every kind of filing in it: the everyday check.
 * --max-usd N stops before a case that could take the run past N dollars, and fails the run.
 *
 * Every run costs real money. When to run it and the monthly limit: docs/filing-check.md.
 *
 * The cases file holds a person's own words, so it never lives in this public repository (keep it in the
 * private project folder). One JSON object per line:
 *   {"id": "gift-reminder", "text": "remind me at 8 pm to close on her gifts",
 *    "expect": [{"kind": "reminder"}, {"kind": "list_item", "list": "gift-ideas"}],
 *    "lists": [{"slug": "gift-ideas", "name": "Gift ideas", "description": "Gifts to give"}],
 *    "people": [{"name": "Riya", "aliases": ["wife"], "relation": "wife", "tastes": null}],
 *    "related": [{"id": "...", "type": "list_item", "list": "watch", "status": "active", "title": "Panchayat", "text": null, "people": []}],
 *    "open": [{"id": "...", "type": "todo", "list": null, "status": "active", "title": "Book Roxie for dinner"}]}
 * kind is an item type, or one of: spend, update, move, tag, person, journal, talk (nothing filed, only a reply).
 * With "trips": [] on a case, also: trip (note_trip) and hint (guess_likes).
 * list is optional; when given it must match too. when: true means it must come with a date or time.
 * open is the open items list the router sees (for "done", "paid", updates).
 *
 * Prints, per case, what was expected and what the router did, then three numbers:
 *   things right   expected things filed with the right kind (and list, when given)
 *   cases right    cases where every expected thing was right and nothing unexpected was filed
 *   noise          things filed that no case expected (talk turned into filing)
 */
import { readFileSync } from "node:fs";
import type { BrainAction, BrainInput, BrainOutput, OrganizeContext } from "../ai/brain.js";
import type { Brain } from "../ai/brain.js";
import { ClaudeBrain } from "../ai/claude.js";
import { RoutedBrain } from "../ai/router.js";
import { STARTERS } from "../domain/lists.js";
import { LISTS } from "../domain/types.js";

interface Expect { kind: string; list?: string | null; when?: boolean }
interface Case {
  id: string;
  text: string;
  expect: Expect[];
  lists?: OrganizeContext["lists"];
  people?: OrganizeContext["people"];
  related?: OrganizeContext["related"];
  open?: BrainInput["openItems"];
  via?: "text" | "voice";
  /** The trips Magnus knows ([] for none). Left out: the app that doesn't ask for more. */
  trips?: string[];
}

/** Line numbers in the cases file (from 1), so no case id appears here. Pick again if the file is reordered. */
export const CORE = [2, 7, 11, 13, 16, 18, 19, 21, 23, 26, 27, 28, 29, 31, 32, 34, 37, 39, 45, 58, 65, 69, 75, 80, 86];

/** The most one case can cost: Haiku and then Sonnet, both writing to their 8,000 token limit. */
export const WORST_CASE_USD = 0.13;

// USD per million tokens: input, output, cache read, 5-minute cache write.
// platform.claude.com/docs/en/about-claude/pricing, 30 Dec 2026.
const RATES: [RegExp, number, number, number, number][] = [
  [/haiku-5/, 0.1, 0.5, 0.01, 0.125], [/sonnet-5/, 2, 10, 0.2, 2.5], [/opus/, 5, 25, 0.5, 6.25],
];

/** What one call cost. A model with no known price counts as the dearest, so the limit is never too loose. */
export function callUsd(model: string | undefined, u: BrainOutput["usage"]): number {
  if (!u) return 0;
  const r = RATES.find(([re]) => re.test(model ?? "")) ?? RATES[RATES.length - 1]!;
  return (u.input * r[1] + u.output * r[2] + u.cacheRead * r[3] + (u.cacheWrite ?? 0) * r[4]) / 1_000_000;
}

/** Adds up what every call through these brains costs, and why the cheap model's answers were thrown away. */
export class Meter {
  usd = 0;
  calls: Record<string, number> = {};
  problems: string[] = [];
  watch(brain: Brain): Brain {
    return {
      process: async (input) => {
        const out = await brain.process(input);
        this.usd += callUsd(out.model, out.usage);
        const name = (out.model ?? "unknown").replace(/^claude-/, "");
        this.calls[name] = (this.calls[name] ?? 0) + 1;
        this.problems.push(...(out.problems ?? []), ...(out.refused ? ["refused"] : []));
        return out;
      },
    };
  }
  /** Is there room under the limit for one more case, at its worst? */
  room(maxUsd: number | null): boolean {
    return maxUsd == null || this.usd + WORST_CASE_USD <= maxUsd;
  }
}

/** What one action amounts to, in the same words as the expectations. */
export function actionKind(a: BrainAction): { kind: string; list: string | null; when?: boolean } {
  switch (a.tool) {
    case "save_item": return {
      kind: a.input.type, list: a.input.list ?? (a.input.new_list ? `new:${a.input.new_list.name}` : null),
      when: !!(a.input.due_date || a.input.remind_at || a.input.event_start),
    };
    case "log_spend": case "edit_spend": return { kind: "spend", list: null };
    case "update_item": return { kind: "update", list: null };
    case "move_item": return { kind: "move", list: a.input.list };
    case "tag_people": return { kind: "tag", list: null };
    case "remember_person": return { kind: "person", list: null };
    case "journal_candidate": return { kind: "journal", list: null };
    case "set_mode": return { kind: "mode", list: null };
    case "find_place": return { kind: "find_place", list: null };
    case "pin_place": return { kind: "pin", list: null };
    case "set_routine": return { kind: "routine", list: null, when: true };
    case "note_trip": return { kind: "trip", list: null, when: !!(a.input.starts_on || a.input.month) };
    case "guess_likes": return { kind: "hint", list: null };
    case "log_goal": return { kind: "goal", list: null };
  }
}

/** Match expected things to what was done, each action used once. */
export function score(expect: Expect[], did: { kind: string; list: string | null; when?: boolean }[]): { right: number; extra: number; exact: boolean } {
  const left = [...did];
  let right = 0;
  for (const e of expect) {
    if (e.kind === "talk") continue;
    const i = left.findIndex((d) => (d.kind === e.kind || (d.kind === "routine" && (e.kind === "reminder" || e.kind === "todo"))) && (e.list === undefined || d.list === e.list || d.list === `new:${e.list}`)
      && (!e.when || !!d.when));
    if (i >= 0) { right++; left.splice(i, 1); }
  }
  // Journal candidates are quiet (nothing saved), so they never count as noise.
  const extra = left.filter((d) => d.kind !== "journal").length;
  const wanted = expect.filter((e) => e.kind !== "talk").length;
  return { right, extra, exact: right === wanted && extra === 0 };
}

async function main() {
  const [file, ...flags] = process.argv.slice(2);
  if (!file) throw new Error("Usage: evalRouter.ts cases.jsonl [--core] [--smart] [--only id1,id2] [--max-usd 0.30]");
  const quiet = flags.includes("--quiet");
  const min = flags.includes("--min") ? Number(flags[flags.indexOf("--min") + 1]) : null;
  const only = flags.includes("--only") ? new Set(flags[flags.indexOf("--only") + 1]!.split(",")) : null;
  const maxUsd = flags.includes("--max-usd") ? Number(flags[flags.indexOf("--max-usd") + 1]) : null;
  if (maxUsd != null && !(maxUsd > 0)) throw new Error("--max-usd needs a number of dollars");
  const core = flags.includes("--core") ? new Set(CORE) : null;
  const meter = new Meter();
  const smartModel = process.env.LIFEOS_MODEL_SMART ?? "claude-sonnet-5-5";
  const fastModel = process.env.LIFEOS_MODEL_FAST ?? "claude-haiku-5-5";
  // Same settings as the server: the everyday (Haiku) tier answers without thinking unless LIFEOS_FAST_THINKING=adaptive.
  const fastThinking = process.env.LIFEOS_FAST_THINKING === "adaptive" ? "adaptive" : "off";
  const make = (m: string) => meter.watch(new ClaudeBrain({
    apiKey: process.env.ANTHROPIC_API_KEY, model: m, effort: (process.env.LIFEOS_CAPTURE_EFFORT as "low" | "medium" | "high" | undefined) ?? "low",
    ...(m === fastModel ? { thinking: fastThinking } : {}), cacheTtl: "5m",
  }));
  const model = flags.includes("--smart") ? smartModel : flags.includes("--fast") ? fastModel : "router";
  const brain: Brain = model === "router" ? new RoutedBrain({ fast: make(fastModel), smart: make(smartModel) }) : make(model);
  const cases = readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l, i) => ({ ...(JSON.parse(l) as Case), line: i + 1 }))
    .filter((c) => (!only || only.has(c.id)) && (!core || core.has(c.line)));

  const starters = LISTS.map((slug) => ({ slug, name: STARTERS[slug].name, description: STARTERS[slug].description }));
  let right = 0, wanted = 0, exact = 0, noise = 0;
  let ran = 0, stopped = false;
  for (const c of cases) {
    if (!meter.room(maxUsd)) { stopped = true; break; }
    ran++;
    const k = c.line, before = meter.problems.length;
    const input: BrainInput = {
      text: c.text, images: [], sharedUrl: null, sharedApp: null,
      now: "Thursday 10 December 2026, 6:00 PM", today: "2026-12-10", timeZone: "Asia/Kolkata",
      activeMode: null, openItems: c.open ?? [], poemSeeds: [], via: c.via ?? "text",
      organize: { lists: [...starters, ...(c.lists ?? [])], canCreateLists: true, people: c.people ?? [], lessons: [], related: c.related ?? [] },
      learn: c.trips ? { trips: c.trips } : null,
    };
    const out = await brain.process(input);
    const did = out.actions.map(actionKind);
    const s = score(c.expect, did);
    const w = c.expect.filter((e) => e.kind !== "talk").length;
    right += s.right; wanted += w; noise += s.extra; if (s.exact) exact++;
    const fmt = (x: { kind: string; list?: string | null }) => x.list ? `${x.kind}@${x.list}` : x.kind;
    // Kinds only: list names are the person's own words too.
    const by = out.model ? ` (${out.model.replace(/^claude-/, "")})` : "";
    const why = [...new Set(meter.problems.slice(before))];
    if (why.length) console.log(`     cheap or smart answer failed the check: ${why.join("; ")}`);
    if (quiet) { console.log(`${s.exact ? "ok  " : "MISS"} case ${k}${by}: want ${c.expect.map((x) => x.kind).join(", ") || "-"} | did ${did.map((x) => x.kind).join(", ") || "-"}`); continue; }
    console.log(`${s.exact ? "ok  " : "MISS"} ${c.id}${by}\n     want ${c.expect.map(fmt).join(", ") || "-"}\n     did  ${did.map(fmt).join(", ") || "-"}${out.reply ? `\n     said ${out.reply.slice(0, 140).replace(/\n/g, " ")}` : ""}`);
  }
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "-");
  const thingsPct = wanted ? (right / wanted) * 100 : 100;
  const cost = `Cost $${meter.usd.toFixed(3)} for ${ran} of ${cases.length} cases (${Object.entries(meter.calls).map(([m, n]) => `${n} ${m}`).join(", ") || "no AI calls"})`
    + (stopped ? `. Stopped early at the $${maxUsd} limit, so the scores cover only part of the set.` : ".");
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Router eval (${model})\n\n| things right | cases right | noise |\n| --- | --- | --- |\n| ${right}/${wanted} (${pct(right, wanted)}) | ${exact}/${ran} (${pct(exact, ran)}) | ${noise} |\n\n${cost}\n`);
  }
  if (stopped || (min != null && thingsPct < min)) process.exitCode = 1;
  console.log(`\n${model}: things right ${right}/${wanted} (${pct(right, wanted)}), cases right ${exact}/${ran} (${pct(exact, ran)}), noise ${noise}\n${cost}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
