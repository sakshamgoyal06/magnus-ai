import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { createItem, getItem } from "./items.js";
import { activeMode, endMode, ModeError, startMode } from "./modes.js";
import { runResumeTriggers } from "./resume.js";
import { changeStatus } from "./items.js";

let db: Db;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

describe("life modes", () => {
  it("crunch pauses Wisdom and Joy todos and resumes them when it expires", async () => {
    const read = await createItem(db, { type: "todo", title: "Read 20 pages", pillar: "wisdom" });
    const ship = await createItem(db, { type: "todo", title: "Ship upload", pillar: "wealth" });
    const { mode, pausedIds } = await startMode(db, "2026-12-03", "crunch", { endsOn: "2026-12-05" });
    expect(pausedIds).toEqual([read.id]);
    expect((await getItem(db, read.id))!.pause_reason).toBe("mode");
    expect((await getItem(db, ship.id))!.status).toBe("active");
    expect((await activeMode(db, "2026-12-04"))!.id).toBe(mode.id);

    const resumed = await runResumeTriggers(db, "2026-12-06");
    expect(resumed).toContain(read.id);
    expect((await getItem(db, read.id))!.status).toBe("active");
    expect(await activeMode(db, "2026-12-06")).toBeNull();
  });

  it("one mode at a time: a new one replaces the old", async () => {
    const first = await startMode(db, "2026-12-03", "sick");
    const second = await startMode(db, "2026-12-03", "away", { endsOn: "2026-12-07", place: "Goa" });
    expect(second.replaced!.id).toBe(first.mode.id);
    expect((await activeMode(db, "2026-12-03"))!.kind).toBe("away");
  });

  it("ending early brings items back", async () => {
    const gym = await createItem(db, { type: "todo", title: "Gym", pillar: "health" });
    const { mode } = await startMode(db, "2026-12-03", "sick");
    await endMode(db, mode.id, "2026-12-03");
    expect((await getItem(db, gym.id))!.status).toBe("active");
  });

  it("caps minimum viable day at 4 weeks in a row", async () => {
    for (let d = 1; d <= 28; d++) {
      const day = new Date(Date.UTC(2026, 10, d)).toISOString().slice(0, 10);
      await db.query(`insert into modes (kind, starts_on, ends_on) values ('mvd', $1, $1)`, [day]);
    }
    await expect(startMode(db, "2026-11-29", "mvd")).rejects.toBeInstanceOf(ModeError);
  });

  it("date triggers resume paused items", async () => {
    const it = await createItem(db, { type: "list_item", list: "songs", title: "Wicked Game" });
    await changeStatus(db, it.id, { action: "pause", reason: "no_time", resume: { kind: "date", on: "2027-01-15" } });
    expect(await runResumeTriggers(db, "2027-01-14")).toEqual([]);
    expect(await runResumeTriggers(db, "2027-01-15")).toEqual([it.id]);
  });
});
