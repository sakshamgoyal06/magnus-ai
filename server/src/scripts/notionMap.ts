import type { NewItem } from "../domain/items.js";
import type { ListName, Pillar } from "../domain/types.js";

/** Notion database title → where its rows go in LifeOS. Titles are matched loosely (emoji and case ignored). */
export const DATABASE_TARGETS: { match: RegExp; type: NewItem["type"]; list: ListName | null; pillar: Pillar | null }[] = [
  { match: /watch/i, type: "list_item", list: "watch", pillar: "joy" },
  { match: /read/i, type: "list_item", list: "read", pillar: "wisdom" },
  { match: /travel/i, type: "list_item", list: "travel", pillar: "joy" },
  { match: /food/i, type: "list_item", list: "food", pillar: "joy" },
  { match: /music|song/i, type: "list_item", list: "songs", pillar: "joy" },
  { match: /poetry/i, type: "list_item", list: "poetry", pillar: "joy" },
  { match: /stor/i, type: "list_item", list: "stories", pillar: "joy" },
  { match: /idea/i, type: "idea", list: "ideas", pillar: null },
  { match: /grocery|shopping/i, type: "shopping", list: null, pillar: null },
  { match: /life tasks|task/i, type: "todo", list: null, pillar: null },
];

/** Empty or unused databases that stay in the export only. */
export const SKIP_DATABASES = /patterns|experiences|daily check/i;

type Prop = { type: string; [k: string]: unknown };
type Row = { id: string; created_time: string; properties: Record<string, Prop> };

const plain = (rt: unknown) => ((rt as { plain_text: string }[] | undefined) ?? []).map((t) => t.plain_text).join("").trim();

export function propText(p: Prop | undefined): string | null {
  if (!p) return null;
  switch (p.type) {
    case "title": return plain(p.title) || null;
    case "rich_text": return plain(p.rich_text) || null;
    case "select": return (p.select as { name: string } | null)?.name ?? null;
    case "status": return (p.status as { name: string } | null)?.name ?? null;
    case "multi_select": return (p.multi_select as { name: string }[]).map((o) => o.name).join(", ") || null;
    case "url": return (p.url as string | null) ?? null;
    case "date": return (p.date as { start: string } | null)?.start ?? null;
    case "number": return p.number == null ? null : String(p.number);
    case "checkbox": return p.checkbox ? "true" : "false";
    default: return null;
  }
}

export function mapStatus(raw: string | null, checkbox: boolean | null): "active" | "doing" | "done" | "dropped" {
  if (checkbox === true) return "done";
  const s = (raw ?? "").toLowerCase();
  if (/removed|dropped|cancel|not interested|archiv/.test(s)) return "dropped";
  if (/watched|read$|^read|finished|done|complete|visited|tried|learned|learnt|bought/.test(s)) return "done";
  if (/watching|reading|learning|progress|doing|started|planning/.test(s)) return "doing";
  return "active";
}

const PILLAR_WORDS: [RegExp, Pillar][] = [[/health|fit|swim|gym|weight|kg/i, "health"], [/wealth|money|₹|liquid|job|company|career|magnus/i, "wealth"], [/wisdom|learn|read|book/i, "wisdom"], [/joy|happi|family|travel|music/i, "joy"]];

export function guessPillar(...texts: (string | null)[]): Pillar | null {
  const t = texts.filter(Boolean).join(" ");
  for (const [re, p] of PILLAR_WORDS) if (re.test(t)) return p;
  return null;
}

/** One Notion row → one LifeOS item. Unknown property names are found by type and by common names. */
export function rowToItem(row: Row, target: (typeof DATABASE_TARGETS)[number]): (NewItem & { notionStatus: string }) | null {
  const props = Object.entries(row.properties);
  const title = propText(props.find(([, p]) => p.type === "title")?.[1]);
  if (!title) return null;
  const byName = (re: RegExp) => props.find(([k]) => re.test(k))?.[1];
  const statusProp = byName(/^status$|^state$|stage/i) ?? props.find(([, p]) => p.type === "status")?.[1];
  const checkbox = props.find(([, p]) => p.type === "checkbox")?.[1];
  const notes = [byName(/notes?|description|details|why|line/i), byName(/author|artist|where|city|cuisine/i)]
    .map(propText).filter(Boolean).join(" · ") || null;
  const url = propText(props.find(([, p]) => p.type === "url")?.[1]);
  const due = propText(byName(/due|date|when/i));
  const status = mapStatus(propText(statusProp), checkbox ? checkbox.checkbox === true : null);
  const pillarProp = propText(byName(/pillar|area|category/i));
  return {
    type: target.type,
    list: target.list,
    title,
    originalText: null,
    notes,
    url,
    pillar: target.pillar ?? guessPillar(pillarProp, title),
    dueDate: due && /^\d{4}-\d{2}-\d{2}/.test(due) && target.type === "todo" ? due.slice(0, 10) : null,
    status: status === "dropped" ? "active" : status,
    source: "import",
    sourceDetail: `notion:${row.id}`,
    createdAt: row.created_time,
    notionStatus: status,
  };
}
