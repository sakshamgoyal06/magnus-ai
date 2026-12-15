import { describe, expect, it } from "vitest";
import type { Item } from "./types.js";
import { buildTaste, type LogRow } from "./taste.js";
import { echoCounts, guessEnergy, NO_SITUATION, whatNow, type WhatNowContext } from "./whatNow.js";

let n = 0;
function item(p: Partial<Item>): Item {
  n++;
  return {
    id: `i${n}`, capture_id: null, type: "todo", list: null, title: `Item ${n}`, original_text: null, notes: null,
    pillar: null, status: "active", someday: false, progress: null, pause_reason: null, pause_note: null,
    resume_trigger: null, paused_at: null, due_date: null, remind_at: null, event_start: null, event_end: null,
    person: null, place: null, source: "text", source_detail: null, url: null, cover_url: null, fit: null,
    rating: null, done_note: null, group_id: null, parent_id: null, goal_id: null, moved_count: 0,
    completed_at: null, deleted_at: null, created_at: `2026-11-0${(n % 9) + 1}T00:00:00Z`,
    updated_at: "2026-11-01T00:00:00Z", ...p,
  };
}

const ctx: WhatNowContext = {
  today: "2026-12-03", minutesFree: 45, pillarOrder: ["wealth", "health", "wisdom", "joy"],
  focusGoalIds: ["g1"], goalGap: {}, energy: "medium", mode: null, notNow: [],
};

describe("whatNow", () => {
  it("a deadline beats pillar rank", () => {
    const rank = item({ title: "Wealth thing", pillar: "wealth" });
    const due = item({ title: "Pay rent", pillar: "joy", due_date: "2026-12-03" });
    expect(whatNow([rank, due], ctx)!.item.title).toBe("Pay rent");
  });

  it("never picks paused or someday items", () => {
    const p = item({ status: "paused", due_date: "2026-12-01" });
    const s = item({ someday: true, due_date: "2026-12-01" });
    const ok = item({ title: "Only this" });
    expect(whatNow([p, s, ok], ctx)!.item.title).toBe("Only this");
  });

  it("skips items that don't fit the free time", () => {
    const long = item({ title: "Long", pillar: "wealth", fit: { minutes: 120 } });
    const short = item({ title: "Short", pillar: "joy", fit: { minutes: 20 } });
    expect(whatNow([long, short], ctx)!.item.title).toBe("Short");
  });

  it("offers a lighter pick after two Not nows", () => {
    const a = item({ title: "A", pillar: "wealth" });
    const b = item({ title: "B", pillar: "wealth" });
    const heavy = item({ title: "Heavy", pillar: "wealth", fit: { minutes: 40, energy: "high" } });
    const light = item({ title: "Light", pillar: "joy", fit: { minutes: 10 } });
    const pick = whatNow([a, b, heavy, light], { ...ctx, notNow: [a.id, b.id] })!;
    expect(pick.item.title).toBe("Light");
    expect(pick.lighter).toBe(true);
  });

  it("offers a Joy item when no task is left", () => {
    const film = item({ type: "list_item", list: "watch", title: "Past Lives", fit: { minutes: 106, energy: "low" } });
    const pick = whatNow([film], { ...ctx, minutesFree: 150 })!;
    expect(pick.kind).toBe("joy");
    expect(pick.item.title).toBe("Past Lives");
  });

  it("explains the pick", () => {
    const f = item({ title: "Upload endpoint", pillar: "wealth", goal_id: "g1", due_date: "2026-12-04" });
    expect(whatNow([f], ctx)!.why).toBe("due tomorrow, moves your focus goal");
  });

  it("a vague item is offered as its first step, sized as the step", () => {
    const vague = item({ title: "Work on portfolio", pillar: "wealth", fit: { minutes: 120, vague: true, first_step: "Write the 3 project headings" } });
    const pick = whatNow([vague], { ...ctx, minutesFree: 20 })!;
    expect(pick.firstStep).toBe("Write the 3 project headings");
    expect(pick.minutes).toBe(10);
  });

  it("errands that need going out wait while you're home, and come first once you're out", () => {
    const errand = item({ title: "Pick up the mixer", pillar: "joy", fit: { minutes: 20, needs: ["out"] } });
    const call = item({ title: "Call the plumber", pillar: "joy", fit: { minutes: 10, needs: ["phone"] } });
    const home = { ...ctx, situation: { ...NO_SITUATION, place: "home" } };
    expect(whatNow([errand, call], home)!.item.title).toBe("Call the plumber");
    const out = { ...ctx, situation: { ...NO_SITUATION, place: "out" } };
    const pick = whatNow([errand, call], out)!;
    expect(pick.item.title).toBe("Pick up the mixer");
    expect(pick.reasons).toContain("you're already out");
  });

  it("laptop work is never offered on the move", () => {
    const deck = item({ title: "Finish deck", pillar: "wealth", fit: { minutes: 30, needs: ["laptop"] } });
    const text = item({ title: "Text Aman", pillar: "joy", fit: { minutes: 5, needs: ["phone"] } });
    expect(whatNow([deck, text], { ...ctx, situation: { ...NO_SITUATION, moving: true } })!.item.title).toBe("Text Aman");
  });

  it("learns from taps: what they keep taking at this time ranks up", () => {
    const wealth = item({ title: "Wealth task", pillar: "wealth", fit: { minutes: 20 } });
    const wisdom = item({ title: "Wisdom task", pillar: "wisdom", fit: { minutes: 20 } });
    expect(whatNow([wealth, wisdom], { ...ctx, partOfDay: "evening" })!.item.title).toBe("Wealth task");
    const row = (pillar: string, action: LogRow["action"]): LogRow => ({
      kind: "task", item_type: "todo", list: null, pillar, size: "medium", effort: "medium", part_of_day: "evening",
      situation: null, action, finished: null,
    });
    const rows = [...Array(6)].flatMap(() => [row("wisdom", "do"), row("wealth", "not_now")]);
    const pick = whatNow([wealth, wisdom], { ...ctx, partOfDay: "evening", taste: buildTaste(rows) })!;
    expect(pick.item.title).toBe("Wisdom task");
    expect(pick.reasons.join(" ")).toMatch(/you usually take/);
  });

  it("now and then tries a close runner-up", () => {
    const a = item({ title: "A", pillar: "wealth" });
    const b = item({ title: "B", pillar: "health" });
    expect(whatNow([a, b], { ...ctx, explore: 0.5 })!.item.title).toBe("A");
    const pick = whatNow([a, b], { ...ctx, explore: 0.05 })!;
    expect(pick.item.title).toBe("B");
    expect(pick.explore).toBe(true);
  });

  it("something they keep coming back to ranks up", () => {
    const a = item({ title: "Portfolio website redesign", pillar: "joy" });
    const b = item({ title: "Other thing", pillar: "joy" });
    const echo = echoCounts([a, b], ["portfolio website redesign", "need to do the portfolio website", "redesign portfolio this week"]);
    expect(echo[a.id]).toBe(2);
    const pick = whatNow([b, a], { ...ctx, echo })!;
    expect(pick.item.title).toBe("Portfolio website redesign");
    expect(pick.reasons).toContain("you keep coming back to it");
  });

  it("guesses energy from what's known, and learns from corrections", () => {
    const base = { dayMode: null, mode: null, hour: 10, notNowsToday: 0, mood: null, correction: 0 };
    expect(guessEnergy(base).energy).toBe("medium");
    expect(guessEnergy({ ...base, dayMode: "recover" })).toEqual({ energy: "low", from: "your health score" });
    expect(guessEnergy({ ...base, hour: 23 }).energy).toBe("low");
    expect(guessEnergy({ ...base, mode: "sick" }).energy).toBe("low");
    expect(guessEnergy({ ...base, hour: 23, correction: 1 })).toEqual({ energy: "medium", from: "how you usually feel at this hour" });
  });
});
