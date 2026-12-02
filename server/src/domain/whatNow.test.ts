import { describe, expect, it } from "vitest";
import type { Item } from "./types.js";
import { whatNow, type WhatNowContext } from "./whatNow.js";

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
});
