/**
 * Snapshot the old Magnus space in Notion to JSON + Markdown, outside git.
 *
 *   NOTION_TOKEN=secret_... npm run export:notion -- [outDir]
 *
 * outDir defaults to ../private/notion-export/<today>/ (gitignored: this repo is public).
 * Read-only: nothing in Notion is changed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MAGNUS_ROOT_PAGE = "3b1b0267bd718142809bea4a24b6f0eb";
const token = process.env.NOTION_TOKEN;
if (!token) throw new Error("Set NOTION_TOKEN (an internal integration with access to the Magnus page).");
const outDir = resolve(process.argv[2] ?? join("..", "private", "notion-export", new Date().toISOString().slice(0, 10)));

async function notion<T>(path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://api.notion.com/v1/${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}`, "notion-version": "2022-06-28", "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 && attempt < 5) { await new Promise((r) => setTimeout(r, 1000 * (attempt + 1))); continue; }
    if (!res.ok) throw new Error(`Notion ${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  }
}

type Block = { id: string; type: string; has_children: boolean; [k: string]: unknown };

async function children(id: string): Promise<Block[]> {
  const out: Block[] = [];
  let cursor: string | undefined;
  do {
    const page = await notion<{ results: Block[]; next_cursor: string | null }>(
      `blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`,
    );
    out.push(...page.results);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  for (const b of out) if (b.has_children && b.type !== "child_page" && b.type !== "child_database") b.children = await children(b.id);
  return out;
}

async function queryDatabase(id: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  let cursor: string | undefined;
  do {
    const page = await notion<{ results: unknown[]; next_cursor: string | null }>(`databases/${id}/query`, {
      page_size: 100, ...(cursor ? { start_cursor: cursor } : {}),
    });
    rows.push(...page.results);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return rows;
}

const richText = (rt: { plain_text: string }[] | undefined) => (rt ?? []).map((t) => t.plain_text).join("");

function toMarkdown(blocks: Block[], depth = 0): string {
  const pad = "  ".repeat(depth);
  return blocks.map((b) => {
    const data = b[b.type] as { rich_text?: { plain_text: string }[]; title?: string; checked?: boolean } | undefined;
    const text = richText(data?.rich_text) || data?.title || "";
    const line =
      b.type === "heading_1" ? `# ${text}` : b.type === "heading_2" ? `## ${text}` : b.type === "heading_3" ? `### ${text}` :
      b.type === "bulleted_list_item" ? `${pad}- ${text}` : b.type === "numbered_list_item" ? `${pad}1. ${text}` :
      b.type === "to_do" ? `${pad}- [${data?.checked ? "x" : " "}] ${text}` : b.type === "quote" ? `> ${text}` :
      b.type === "child_page" ? `[page] ${text}` : b.type === "child_database" ? `[database] ${text}` : text;
    const kids = (b.children as Block[] | undefined) ?? [];
    return kids.length ? `${line}\n${toMarkdown(kids, depth + 1)}` : line;
  }).join("\n");
}

const safe = (s: string) => s.replace(/[^\p{L}\p{N} _.-]+/gu, "").trim().slice(0, 80) || "untitled";

async function exportPage(id: string, dir: string, title: string) {
  mkdirSync(dir, { recursive: true });
  const blocks = await children(id);
  writeFileSync(join(dir, `${safe(title)}.json`), JSON.stringify(blocks, null, 2));
  writeFileSync(join(dir, `${safe(title)}.md`), `# ${title}\n\n${toMarkdown(blocks)}\n`);
  for (const b of blocks) {
    if (b.type === "child_page") {
      const t = (b.child_page as { title: string }).title;
      await exportPage(b.id, join(dir, safe(title)), t);
    } else if (b.type === "child_database") {
      const t = (b.child_database as { title: string }).title;
      const rows = await queryDatabase(b.id);
      const meta = await notion<unknown>(`databases/${b.id}`);
      mkdirSync(join(dir, "databases"), { recursive: true });
      writeFileSync(join(dir, "databases", `${safe(t)}.json`), JSON.stringify({ id: b.id, title: t, schema: meta, rows }, null, 2));
      console.log(`  ${t}: ${rows.length} rows`);
    }
  }
}

console.log(`Exporting the Magnus space to ${outDir}`);
await exportPage(MAGNUS_ROOT_PAGE, outDir, "Magnus");
writeFileSync(join(outDir, "EXPORTED_AT.txt"), `${new Date().toISOString()}\n`);
console.log("Done. Nothing in Notion was changed.");
