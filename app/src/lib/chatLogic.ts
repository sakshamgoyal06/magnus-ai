// Pure helpers for the Chat tab, with no React Native imports, so they run under `node --test`.
// See docs/chat.md for what the chat does and why.

// ---------- server-sent events ----------

export interface SseEvent { event: string; data: string }

/**
 * Split a growing text buffer into whole server-sent events. Returns the events and the unfinished
 * tail to keep for the next chunk. Comment lines (": ping") are dropped.
 */
export function parseSse(buffer: string): { events: SseEvent[]; rest: string } {
  const text = buffer.replace(/\r\n/g, "\n");
  const blocks = text.split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: SseEvent[] = [];
  for (const block of blocks) {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const i = line.indexOf(":");
      const field = i < 0 ? line : line.slice(0, i);
      const value = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    if (data.length || event !== "message") events.push({ event, data: data.join("\n") });
  }
  return { events, rest };
}

// ---------- turns, versions and day separators ----------

/** The fields of a chat row these helpers need (see ChatRow in db.ts). */
export interface TurnRow {
  id: string; role: "me" | "magnus"; createdAt: string;
  hidden?: boolean; replaces?: string | null;
}

export type ChatEntry<R extends TurnRow> =
  | { type: "day"; key: string; label: string }
  | {
      type: "turn"; key: string;
      /** What the person said, in the version being shown. Null for an answer whose question is no longer on the phone. */
      me: R | null;
      reply: R | null;
      /** Every version of this turn, oldest first (edits and retries). The newest is the live one. */
      versions: R[];
      index: number;
      head: R | null;
    };

/**
 * Group rows into turns (what the person said plus Magnus's answer), oldest first, with a day label
 * where the day changes. An edited or retried turn keeps its earlier versions (hidden rows chained
 * by `replaces`); `picks` says which version to show for a turn (by its newest row's id).
 */
export function buildTurns<R extends TurnRow>(rows: R[], picks: Record<string, number> = {}, now = new Date()): ChatEntry<R>[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const replies = new Map<string, R>();
  for (const r of rows) if (r.role === "magnus" && r.id.endsWith(":r")) replies.set(r.id.slice(0, -2), r);

  const out: ChatEntry<R>[] = [];
  let lastDay = "";
  const day = (iso: string) => {
    const d = new Date(iso);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (key !== lastDay) {
      lastDay = key;
      out.push({ type: "day", key: `day:${key}`, label: dayLabel(d, now) });
    }
  };

  for (const r of rows) {
    if (r.hidden) continue;
    if (r.role === "me") {
      const versions: R[] = [r];
      const seen = new Set([r.id]);
      let prev = r.replaces ? byId.get(r.replaces) : undefined;
      while (prev && !seen.has(prev.id)) {
        versions.unshift(prev);
        seen.add(prev.id);
        prev = prev.replaces ? byId.get(prev.replaces) : undefined;
      }
      const pick = picks[r.id];
      const index = pick != null && pick >= 0 && pick < versions.length ? pick : versions.length - 1;
      const me = versions[index];
      day(r.createdAt);
      out.push({ type: "turn", key: r.id, me, reply: replies.get(me.id) ?? null, versions, index, head: r });
    } else if (!(r.id.endsWith(":r") && byId.has(r.id.slice(0, -2)))) {
      // An answer whose question isn't on the phone (older history).
      day(r.createdAt);
      out.push({ type: "turn", key: r.id, me: null, reply: r, versions: [], index: 0, head: null });
    }
  }
  return out;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Today", "Yesterday", "Monday" (this week), "3 Dec", "3 Dec 2025". */
export function dayLabel(d: Date, now = new Date()): string {
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return WEEKDAYS[d.getDay()];
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ""}`;
}

// ---------- a small Markdown reader for Magnus's answers ----------

export type Block =
  | { type: "p"; text: string }
  | { type: "h"; level: 1 | 2 | 3; text: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[]; start: number }
  | { type: "quote"; text: string }
  | { type: "code"; lang: string | null; text: string }
  | { type: "rule" };

/** Paragraphs, headings, bullet and numbered lists, quotes, code blocks and rules. Anything else is a paragraph. */
export function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const endPara = () => { if (para.length) { out.push({ type: "p", text: para.join("\n") }); para = []; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      endPara();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      out.push({ type: "code", lang: fence[1] || null, text: body.join("\n") });
      continue;
    }
    if (!line.trim()) { endPara(); continue; }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { endPara(); out.push({ type: "h", level: h[1].length as 1 | 2 | 3, text: h[2].trim() }); continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { endPara(); out.push({ type: "rule" }); continue; }
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    if (ul) {
      endPara();
      const last = out[out.length - 1];
      if (last?.type === "ul") last.items.push(ul[1]);
      else out.push({ type: "ul", items: [ul[1]] });
      continue;
    }
    const ol = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (ol) {
      endPara();
      const last = out[out.length - 1];
      if (last?.type === "ol") last.items.push(ol[2]);
      else out.push({ type: "ol", items: [ol[2]], start: Number(ol[1]) });
      continue;
    }
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) {
      endPara();
      const last = out[out.length - 1];
      if (last?.type === "quote") last.text += "\n" + q[1];
      else out.push({ type: "quote", text: q[1] });
      continue;
    }
    // A line that continues a list item (indented) joins it.
    const last = out[out.length - 1];
    if (!para.length && /^\s{2,}\S/.test(line) && (last?.type === "ul" || last?.type === "ol")) {
      last.items[last.items.length - 1] += " " + line.trim();
      continue;
    }
    para.push(line);
  }
  endPara();
  return out;
}

export type Span =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; url: string };

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/|mailto:|tel:)[^)\s]+\)|https?:\/\/[^\s<>()]+[^\s<>().,!?;:'"]|\*[^*\s][^*\n]*\*)/g;

/** **bold**, *italic*, `code`, [links](https://…) and bare https:// links. Underscores are left alone (snake_case, Hindi transliteration). */
export function parseInline(src: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of src.matchAll(INLINE)) {
    const tok = m[0];
    const i = m.index ?? 0;
    if (i > at) out.push({ type: "text", text: src.slice(at, i) });
    if (tok.startsWith("**")) out.push({ type: "bold", text: tok.slice(2, -2) });
    else if (tok.startsWith("`")) out.push({ type: "code", text: tok.slice(1, -1) });
    else if (tok.startsWith("[")) {
      const mm = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/)!;
      out.push({ type: "link", text: mm[1], url: mm[2] });
    } else if (tok.startsWith("http")) out.push({ type: "link", text: tok, url: tok });
    else out.push({ type: "italic", text: tok.slice(1, -1) });
    at = i + tok.length;
  }
  if (at < src.length) out.push({ type: "text", text: src.slice(at) });
  return out;
}

/** Plain text for Copy and Share: Markdown marks taken out, lists kept readable. */
export function plainText(src: string): string {
  return parseBlocks(src).map((b) => {
    const inline = (s: string) => parseInline(s).map((x) => (x.type === "link" && x.text !== x.url ? `${x.text} (${x.url})` : x.text)).join("");
    switch (b.type) {
      case "p": case "quote": return inline(b.text);
      case "h": return inline(b.text);
      case "ul": return b.items.map((it) => `• ${inline(it)}`).join("\n");
      case "ol": return b.items.map((it, n) => `${b.start + n}. ${inline(it)}`).join("\n");
      case "code": return b.text;
      case "rule": return "";
    }
  }).filter(Boolean).join("\n\n");
}
