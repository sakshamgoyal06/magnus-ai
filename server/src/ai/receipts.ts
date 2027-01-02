import type Anthropic from "@anthropic-ai/sdk";
import type { ChatTurn } from "../domain/chatContext.js";

/**
 * Only a tool call saves something. Magnus once saw his past saves as "[filed: list_item "Dune"]" in his own
 * earlier replies, and started writing that line instead of calling the tool: the reply said the book was
 * added, and nothing was. So his history never shows a save as his own words, and a reply that still
 * contains such a line is never trusted.
 */
// Without its closing bracket it ends at the end of that line, so the rest of the reply stays.
const WRITTEN = /\[\s*filed\s*:(?:(?:"[^"]*"|[^\]"])*\]|[^\n]*)/gi;

/** The things one written line lists: split at commas outside quotes, without a trailing "url …". */
const entries = (line: string) =>
  (line.replace(/^\[\s*filed\s*:|\]$/gi, "").match(/(?:"[^"]*"|[^,"]|")+?(?=,|$)/g) ?? [])
    .map((e) => e.replace(/^[,\s]+/, "").trim()).filter((e) => e && !/^url\b/i.test(e));

/** The reply without any written-out save line, and the things those lines said were saved. */
export function readReply(reply: string | null): { text: string | null; written: boolean; claimed: string[] } {
  const lines = reply?.match(WRITTEN) ?? [];
  if (!lines.length) return { text: reply, written: false, claimed: [] };
  const claimed = lines.flatMap(entries);
  const text = reply!.replace(WRITTEN, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text: text || null, written: true, claimed };
}

const SPENDS = new Set(["log_spend", "edit_spend"]);
const NOT_SAVES = new Set(["find_place", "guess_likes", "journal_candidate"]);

/** The reply lists more saves than its tool calls make. A spend can't stand in for a list item, or the other way round. */
export function overclaims(claimed: string[], actions: { tool: string }[]): boolean {
  const spends = claimed.filter((c) => /^spend\b/i.test(c)).length;
  return spends > actions.filter((a) => SPENDS.has(a.tool)).length
    || claimed.length - spends > actions.filter((a) => !SPENDS.has(a.tool) && !NOT_SAVES.has(a.tool)).length;
}

type Message = Anthropic.Beta.Messages.BetaMessageParam;

/**
 * Earlier turns as a real conversation, so a follow-up ("and what about Friday?") makes sense. What each turn
 * saved is told by the app in the next user message, so there is nothing in his own voice to copy.
 */
export function conversation(turns: ChatTurn[], content: Anthropic.Beta.Messages.BetaContentBlockParam[]): Message[] {
  const out: Message[] = [];
  let note: string | null = null;
  const withNote = (said: string) => (note ? `${note}\n\n${said}` : said);
  for (const t of turns) {
    out.push({ role: "user", content: withNote(t.said) });
    if (t.answered) out.push({ role: "assistant", content: t.answered });
    note = t.saved?.length ? `(App note: your tool calls for the message before this one saved ${t.saved.join(", ")}.)`
      : t.unsaved ? "(App note: nothing was saved for the message before this one, whatever the reply said.)"
      : null;
  }
  out.push({ role: "user", content: note ? [...content.slice(0, -1), { type: "text", text: note }, ...content.slice(-1)] : content });
  return out;
}

/** Goes with the context whenever there are earlier turns. */
export const HISTORY_NOTE =
  "App notes in the conversation are written by the app, not by them or you. Never write one, or a list of what you filed, in a reply: only a tool call saves anything, and the app shows its own card for it.";
