import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { changeStatus, createItem, findDuplicate, logProgress, updateItem } from "./items.js";
import { isOverdue } from "./status.js";

let db: Db;
beforeEach(async () => { db = await createTestDb(); });
afterEach(async () => { await db.close(); });

describe("items", () => {
  it("keeps original words and returns date strings", async () => {
    const item = await createItem(db, {
      type: "list_item", list: "poetry", title: "Qabil: pathar se sakht haath",
      originalText: "pathar se sakht haath, rui sa fer rahi ho apne chehre pe", dueDate: "2026-12-05",
    });
    expect(item.original_text).toBe("pathar se sakht haath, rui sa fer rahi ho apne chehre pe");
    expect(item.due_date).toBe("2026-12-05");
    expect(item.status).toBe("active");
  });

  it("pauses with a reason and resume trigger, and a paused item is never overdue", async () => {
    const item = await createItem(db, { type: "todo", title: "Fix the cooker", dueDate: "2026-11-01" });
    const paused = await changeStatus(db, item.id, {
      action: "pause", reason: "waiting_on_someone", resume: { kind: "person", who: "Raju" },
    });
    expect(paused.status).toBe("paused");
    expect(paused.pause_reason).toBe("waiting_on_someone");
    expect(paused.resume_trigger).toEqual({ kind: "person", who: "Raju" });
    expect(isOverdue(paused, "2026-12-02")).toBe(false);
    const back = await changeStatus(db, item.id, { action: "resume" });
    expect(back.status).toBe("active");
    expect(back.pause_reason).toBeNull();
    expect(isOverdue(back, "2026-12-02")).toBe(true);
  });

  it("rejects impossible changes", async () => {
    const item = await createItem(db, { type: "todo", title: "Call Nani" });
    await expect(changeStatus(db, item.id, { action: "resume" })).rejects.toThrow(/Can't resume/);
  });

  it("finishes with a rating", async () => {
    const item = await createItem(db, { type: "list_item", list: "watch", title: "Past Lives" });
    const done = await changeStatus(db, item.id, { action: "done", rating: "loved", note: "the ending" });
    expect(done.status).toBe("done");
    expect(done.rating).toBe("loved");
    expect(done.done_note).toBe("the ending");
    expect(done.completed_at).not.toBeNull();
  });

  it("logs progress and finishes at the total", async () => {
    const item = await createItem(db, {
      type: "list_item", list: "read", title: "Sapiens", progress: { current: 300, total: 340, unit: "pages" },
    });
    const more = await logProgress(db, item.id, { add: 20 });
    expect(more.status).toBe("doing");
    expect(more.progress).toEqual({ current: 320, total: 340, unit: "pages" });
    const end = await logProgress(db, item.id, { add: 20 });
    expect(end.status).toBe("done");
  });

  it("counts date moves", async () => {
    const item = await createItem(db, { type: "todo", title: "Pay rent", dueDate: "2026-12-04" });
    const moved = await updateItem(db, item.id, { dueDate: "2026-12-05" });
    expect(moved!.moved_count).toBe(1);
  });

  it("finds duplicates by normalised title", async () => {
    await createItem(db, { type: "list_item", list: "watch", title: "Past Lives" });
    expect(await findDuplicate(db, { type: "list_item", list: "watch", title: "past lives!" })).not.toBeNull();
    expect(await findDuplicate(db, { type: "list_item", list: "read", title: "Past Lives" })).toBeNull();
  });
});
