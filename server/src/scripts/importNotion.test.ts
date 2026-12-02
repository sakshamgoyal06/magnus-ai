import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.js";
import { createTestDb } from "../db/testDb.js";
import { listItems } from "../domain/items.js";
import { importExport } from "./importNotion.js";

const t = (s: string) => [{ plain_text: s }];
const row = (id: string, title: string, status: string, notes?: string, created = "2026-08-12T04:01:44Z") => ({
  id, created_time: created,
  properties: {
    Title: { type: "title", title: t(title) },
    Status: { type: "select", select: { name: status } },
    Notes: { type: "rich_text", rich_text: notes ? t(notes) : [] },
  },
});

let db: Db;
let dir: string;
beforeEach(async () => {
  db = await createTestDb();
  dir = mkdtempSync(join(tmpdir(), "notion-"));
  mkdirSync(join(dir, "databases"));
  writeFileSync(join(dir, "databases", "Watchlist.json"), JSON.stringify({ id: "w", title: "🎬 Watchlist", rows: [
    row("1", "Aftersun", "Want to Watch"),
    row("2", "Aftersun", "Removed"),
    row("3", "Invite", "Watched", "Really good. Unexpected comedy in a single room."),
    row("4", "Aadarsh Baal Vidhyalaya", "Watching"),
    row("5", "How to Get to Heaven from Belfast", "Removed", "Didn't like the setup."),
  ] }));
  writeFileSync(join(dir, "databases", "Patterns.json"), JSON.stringify({ id: "p", title: "🔍 Patterns", rows: [] }));
  writeFileSync(join(dir, "databases", "Life tasks.json"), JSON.stringify({ id: "l", title: "✅ Life tasks", rows: [
    row("6", "buy imli", "Not started", undefined, "2026-08-20T00:00:00Z"),
  ] }));
});
afterEach(async () => { await db.close(); });

describe("Notion import", () => {
  it("maps statuses, drops removed duplicates, and is safe to run twice", async () => {
    const first = await importExport(db, dir);
    expect(first["🎬 Watchlist"]).toEqual({ imported: 4, skipped: 1 });
    const watch = await listItems(db, { list: "watch" });
    const by = (title: string) => watch.find((i) => i.title === title)!;
    expect(by("Invite").status).toBe("done");
    expect(by("Invite").notes).toContain("Unexpected comedy");
    expect(by("Aadarsh Baal Vidhyalaya").status).toBe("doing");
    expect(by("How to Get to Heaven from Belfast").status).toBe("dropped");
    expect(by("Aftersun").status).toBe("active");
    expect(by("Aftersun").pillar).toBe("joy");

    const task = (await listItems(db, { type: "todo" }))[0];
    expect(task.someday).toBe(true);

    const second = await importExport(db, dir);
    expect(second["🎬 Watchlist"].imported).toBe(0);
  });
});
