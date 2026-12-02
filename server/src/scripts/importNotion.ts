/**
 * Load a Notion export (from exportNotion.ts) into the LifeOS database.
 *
 *   LIFEOS_DATABASE_URL=... npm run import:notion -- <exportDir> [--dry-run]
 *
 * Safe to run twice: rows already imported (matched on their Notion id) are skipped.
 * Goals go to the goals table (status waiting; focus is picked in the setup). Old life tasks
 * older than 30 days go to Someday so Today never starts with a backlog.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createPgDb, type Db } from "../db/db.js";
import { changeStatus, createItem } from "../domain/items.js";
import { DATABASE_TARGETS, guessPillar, propText, rowToItem, SKIP_DATABASES } from "./notionMap.js";

type Row = { id: string; created_time: string; properties: Record<string, { type: string; [k: string]: unknown }> };
type DbFile = { id: string; title: string; rows: Row[] };

export async function importExport(db: Db, dir: string, dryRun = false) {
  const dbDir = join(dir, "databases");
  const report: Record<string, { imported: number; skipped: number }> = {};
  const seen = new Set((await db.query<{ source_detail: string }>(
    `select source_detail from items where source_detail like 'notion:%'`)).map((r) => r.source_detail));
  const seenGoals = new Set((await db.query<{ title: string }>(`select lower(title) as title from goals`)).map((r) => r.title));
  const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();

  for (const file of readdirSync(dbDir).filter((f) => f.endsWith(".json")).sort()) {
    const data = JSON.parse(readFileSync(join(dbDir, file), "utf8")) as DbFile;
    const r = (report[data.title] = { imported: 0, skipped: 0 });
    if (SKIP_DATABASES.test(data.title)) { r.skipped = data.rows.length; continue; }

    if (/goal/i.test(data.title)) {
      for (const row of data.rows) {
        const props = Object.values(row.properties);
        const title = propText(props.find((p) => p.type === "title"));
        if (!title || seenGoals.has(title.toLowerCase())) { r.skipped++; continue; }
        const pillarRaw = propText(Object.entries(row.properties).find(([k]) => /pillar|area/i.test(k))?.[1]);
        const pillar = guessPillar(pillarRaw, title) ?? "wealth";
        if (!dryRun) {
          await db.query(
            `insert into goals (pillar, title, status, source) values ($1, $2, 'waiting', 'notion')`, [pillar, title]);
        }
        seenGoals.add(title.toLowerCase());
        r.imported++;
      }
      continue;
    }

    const target = DATABASE_TARGETS.find((t) => t.match.test(data.title));
    if (!target) { r.skipped = data.rows.length; continue; }
    // Notion kept removed copies next to live ones ("Aftersun" twice): a removed row is skipped
    // when a live row with the same title exists.
    const liveTitles = new Set(data.rows.map((row) => rowToItem(row, target))
      .filter((m) => m && m.notionStatus !== "dropped").map((m) => m!.title.toLowerCase()));
    for (const row of data.rows) {
      const mapped = rowToItem(row, target);
      if (!mapped) { r.skipped++; continue; }
      if (seen.has(mapped.sourceDetail!)) { r.skipped++; continue; }
      if (mapped.notionStatus === "dropped" && liveTitles.has(mapped.title.toLowerCase())) { r.skipped++; continue; }
      const { notionStatus, ...item } = mapped;
      if (item.type === "todo" && item.status !== "done" && (item.createdAt ?? "") < cutoff) item.someday = true;
      if (!dryRun) {
        const saved = await createItem(db, item);
        if (notionStatus === "dropped") await changeStatus(db, saved.id, { action: "drop", note: "Removed in Notion" });
      }
      r.imported++;
    }
  }
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) throw new Error("Usage: npm run import:notion -- <exportDir> [--dry-run]");
  const url = process.env.LIFEOS_DATABASE_URL;
  if (!url) throw new Error("Set LIFEOS_DATABASE_URL");
  const db = createPgDb(url);
  const report = await importExport(db, dir, process.argv.includes("--dry-run"));
  console.table(report);
  await db.close();
}
