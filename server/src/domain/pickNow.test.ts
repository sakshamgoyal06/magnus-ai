import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OWNER_ID, scopedDb, type Db } from "../db/db.js";
import { createRootTestDb } from "../db/testDb.js";
import { runUserJobs } from "../jobs.js";
import { createItem, getItem } from "./items.js";
import {
  actOnPick, forgetWhatNow, notePomodoro, runWhatNow, tagOpenItems, whatNowProfile,
  type SummaryInput, type TagInput, type WhatNowWriter, type WhyInput,
} from "./pickNow.js";

class FakeWriter implements WhatNowWriter {
  whys: WhyInput[] = [];
  tags: TagInput[][] = [];
  sums: SummaryInput[] = [];
  async why(i: WhyInput) {
    this.whys.push(i);
    return { out: { why: `Because ${i.reasons[0] ?? "it's next"}.`, firstStep: i.vague ? "Open the doc and write 3 headings" : null }, model: "claude-haiku-5-5", usage: { input: 1500, output: 40 } };
  }
  async tag(items: TagInput[]) {
    this.tags.push(items);
    return {
      out: items.map((t) => ({ id: t.id, minutes: 15, energy: "low" as const, needs: ["phone" as const], vague: /work on/i.test(t.title), first_step: /work on/i.test(t.title) ? "List 3 sections" : null })),
      model: "claude-haiku-5-5", usage: { input: 900, output: 300 },
    };
  }
  async summarize(i: SummaryInput) {
    this.sums.push(i);
    return { out: ["You start short things in the morning."], model: "claude-sonnet-5-5", usage: { input: 800, output: 60 } };
  }
}

let root: Db;
let db: Db;
let writer: FakeWriter;
// 10:00 in India
const NOW = new Date("2026-12-15T04:30:00Z");
const opts = () => ({ now: NOW, timeZone: "Asia/Kolkata", writer, random: () => 1 });

beforeEach(async () => { root = await createRootTestDb(); db = scopedDb(root, OWNER_ID); writer = new FakeWriter(); });
afterEach(async () => { await root.close(); });

describe("What now with context", () => {
  it("logs each pick, writes the why once per situation, and gives fact chips", async () => {
    await createItem(db, { type: "todo", title: "Pay electricity bill", pillar: "wealth", dueDate: "2026-12-15", fit: { minutes: 10, needs: ["phone"] } });
    const a = await runWhatNow(db, { minutesFree: 40, notNow: [] }, opts());
    expect(a.pick!.item.title).toBe("Pay electricity bill");
    expect(a.why).toBe("Because due today.");
    expect(a.logId).toBeTruthy();
    expect(a.facts.map((f) => f.key)).toEqual(["free", "energy"]);
    expect(a.facts.find((f) => f.key === "free")!.next).toBe(20);

    const b = await runWhatNow(db, { minutesFree: 40, notNow: [] }, opts());
    expect(b.why).toBe("Because due today.");
    expect(writer.whys).toHaveLength(1); // same pick, same situation: no second call

    const usage = await db.query<{ kind: string }>(`select kind from ai_usage`);
    expect(usage.map((u) => u.kind)).toEqual(["what_now"]);
  });

  it("a Not now rests the item even after the sheet closes", async () => {
    await createItem(db, { type: "todo", title: "Gym", pillar: "health", dueDate: "2026-12-15" });
    await createItem(db, { type: "todo", title: "Read 10 pages", pillar: "wisdom" });
    const a = await runWhatNow(db, { minutesFree: 60, notNow: [] }, opts());
    expect(a.pick!.item.title).toBe("Gym");
    await actOnPick(db, a.logId!, "not_now");
    const b = await runWhatNow(db, { minutesFree: 60, notNow: [] }, opts());
    expect(b.pick!.item.title).toBe("Read 10 pages");
  });

  it("closing without a tap never overwrites a real tap", async () => {
    await createItem(db, { type: "todo", title: "Gym" });
    const a = await runWhatNow(db, { minutesFree: 60, notNow: [] }, opts());
    await actOnPick(db, a.logId!, "do");
    expect(await actOnPick(db, a.logId!, "closed")).toBe(false);
    const [row] = await db.query<{ action: string }>(`select action from whatnow_log where id = $1`, [a.logId]);
    expect(row.action).toBe("do");
  });

  it("a tapped fact changes the pick and is saved on the pick it corrected", async () => {
    await createItem(db, { type: "todo", title: "Deep work on pitch deck", pillar: "wealth", fit: { minutes: 50, energy: "high", needs: ["laptop", "quiet"] } });
    await createItem(db, { type: "todo", title: "Reply to Rohan", pillar: "joy", fit: { minutes: 5, energy: "low", needs: ["phone"] } });
    const a = await runWhatNow(db, { minutesFree: 90, notNow: [], signals: { place: "home" } }, opts());
    expect(a.pick!.item.title).toBe("Deep work on pitch deck");
    expect(a.facts[0]).toMatchObject({ key: "place", label: "Home", next: "work" });
    // They're actually out: the laptop task makes no sense.
    const b = await runWhatNow(db, {
      minutesFree: 90, notNow: [], signals: { place: "home" }, overrides: { place: "out" },
      replaces: a.logId, flips: [{ key: "place", from: "home", to: "out" }],
    }, opts());
    expect(b.pick!.item.title).toBe("Reply to Rohan");
    const [row] = await db.query<{ flips: unknown[] }>(`select flips from whatnow_log where id = $1`, [a.logId]);
    expect(row.flips).toEqual([{ key: "place", from: "home", to: "out" }]);
  });

  it("a vague item comes with a first step, saved on the item", async () => {
    const it_ = await createItem(db, { type: "todo", title: "Work on portfolio", pillar: "wealth", fit: { minutes: 90, vague: true } });
    const a = await runWhatNow(db, { minutesFree: 30, notNow: [] }, opts());
    expect(a.firstStep).toBe("Open the doc and write 3 headings");
    expect((await getItem(db, it_.id))!.fit!.first_step).toBe("Open the doc and write 3 headings");
  });

  it("without a writer the code's reasons are the why", async () => {
    await createItem(db, { type: "todo", title: "Pay rent", dueDate: "2026-12-15" });
    const a = await runWhatNow(db, { minutesFree: 30, notNow: [] }, { ...opts(), writer: null });
    expect(a.why).toMatch(/due today/);
  });

  it("a finished Pomodoro is noted on the pick", async () => {
    const item = await createItem(db, { type: "todo", title: "Gym" });
    const a = await runWhatNow(db, { minutesFree: 60, notNow: [] }, opts());
    await actOnPick(db, a.logId!, "do");
    await notePomodoro(db, item.id, true);
    const [row] = await db.query<{ finished: boolean }>(`select finished from whatnow_log where id = $1`, [a.logId]);
    expect(row.finished).toBe(true);
  });

  it("tags untagged open tasks and leaves what's already known", async () => {
    const a = await createItem(db, { type: "todo", title: "Work on portfolio" });
    const b = await createItem(db, { type: "todo", title: "Call bank", fit: { minutes: 30 } });
    await createItem(db, { type: "list_item", list: "watch", title: "Dune" });
    expect(await tagOpenItems(db, writer, "2026-12-15")).toBe(2);
    expect(writer.tags[0].map((t) => t.title).sort()).toEqual(["Call bank", "Work on portfolio"]);
    expect((await getItem(db, a.id))!.fit).toMatchObject({ minutes: 15, needs: ["phone"], vague: true, first_step: "List 3 sections" });
    expect((await getItem(db, b.id))!.fit).toMatchObject({ minutes: 30, needs: ["phone"] });
    expect(await tagOpenItems(db, writer, "2026-12-15")).toBe(0);
  });

  it("Sunday evening job writes the summary; profile and forget work", async () => {
    await createItem(db, { type: "todo", title: "Gym" });
    for (let k = 0; k < 6; k++) {
      const p = await runWhatNow(db, { minutesFree: 60, notNow: [] }, opts());
      await actOnPick(db, p.logId!, k % 2 ? "do" : "not_now");
      await db.query(`update whatnow_log set acted_at = now() - interval '5 hours'`);
    }
    // Sunday 20 Dec 2026, 19:30 in India
    await runUserJobs(root, { id: OWNER_ID, time_zone: "Asia/Kolkata" }, { journaler: {} as never, google: null, mail: null, whatNow: writer }, new Date("2026-12-20T14:00:00Z"));
    expect(writer.sums).toHaveLength(1);
    expect(writer.sums[0].facts[0]).toMatch(/6 picks: 3 started, 3 Not now/);
    const prof = await whatNowProfile(db);
    expect(prof.summary).toEqual(["You start short things in the morning."]);
    expect(prof.stats.shown).toBe(6);
    await forgetWhatNow(db);
    expect((await whatNowProfile(db)).stats.shown).toBe(0);
  });
});
