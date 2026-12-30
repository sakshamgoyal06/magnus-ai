import { describe, expect, it } from "vitest";
import { ClaudeJournaler, type JournalInput, type WeekInput } from "./journal.js";
import type { ReviewInput } from "../domain/goalReview.js";
import { ClaudeReviewer } from "./review.js";

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";

/** Swaps the real client for one that keeps the request and answers with the given tool call. */
function capture(target: object, input: unknown = {}) {
  const sent: any[] = [];
  (target as any).client = {
    beta: { messages: { create: async (req: any) => {
      sent.push(req);
      return { model: req.model, stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 },
        content: [{ type: "thinking", thinking: "" }, { type: "tool_use", id: "t", name: req.tools[0].name, input }] };
    } } },
  };
  return sent;
}

const week: WeekInput = { from: "2026-12-21", to: "2026-12-27", writing: [], moved: [], themeMood: [] };
const entry: JournalInput = { text: "A long day", today: "2026-12-27", now: "22:00", candidates: [] };
const quiet = { created: 0, done: 0, focusMinutes: 0, moments: [] };
const goals: ReviewInput = {
  today: "2026-12-27", windowDays: 3, name: null, northStar: null, profile: "", day: null, nonNegotiables: [], goals: [],
  activity: { health: quiet, wealth: quiet, wisdom: quiet, joy: quiet }, habits: [], lists: [], health: null, healthActiveDays: 0,
  schedule: [], overdue: [], journal: [], threads: [], said: [], activeMode: null, lastReview: null, flags: [],
};

const calls: [string, string, (model: string) => Promise<any>][] = [
  ["the week's page", "week_page", async (model) => {
    const j = new ClaudeJournaler({ apiKey: "test", model, effort: "low" });
    const sent = capture(j);
    await j.weekBook(week);
    return sent[0];
  }],
  ["a journal entry", "structure_entry", async (model) => {
    const j = new ClaudeJournaler({ apiKey: "test", model, effort: "low" });
    const sent = capture(j);
    await j.structure(entry);
    return sent[0];
  }],
  ["the goal check", "goal_review", async (model) => {
    const r = new ClaudeReviewer({ apiKey: "test", model, effort: "low" });
    const sent = capture(r);
    await r.review(goals);
    return sent[0];
  }],
];

describe("requests that must answer through one tool", () => {
  it.each(calls)("%s: Sonnet is told to call it, never forced (that is a 400)", async (_, name, run) => {
    const req = await run(SONNET);
    expect(req.tool_choice).toEqual({ type: "auto" });
    expect(req.messages[0].content).toMatch(new RegExp(`Call ${name} now\\.$`));
  });

  it.each(calls)("%s: Haiku is still forced", async (_, name, run) => {
    const req = await run(HAIKU);
    expect(req.tool_choice).toEqual({ type: "tool", name });
    expect(req.messages[0].content).not.toContain(`Call ${name} now.`);
  });

  it("reads the week's page from Sonnet's answer", async () => {
    const j = new ClaudeJournaler({ apiKey: "test", model: SONNET, effort: "low" });
    capture(j, { note: "A full week.", lines: [], trip: null });
    expect((await j.weekBook(week)).week).toEqual({ note: "A full week.", lines: [], trip: null });
  });
});
