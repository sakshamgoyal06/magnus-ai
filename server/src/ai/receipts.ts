import type Anthropic from "@anthropic-ai/sdk";
import type { ChatTurn } from "../domain/chatContext.js";

/**
 * Only a tool call saves something. Magnus once saw his past saves as "[filed: list_item "Dune"]" in his own
 * earlier replies, and started writing that line instead of calling the tool: the reply said the book was
 * added, and nothing was. So his history never shows a save as his own words, and a reply that still
 * contains such a line is never trusted.
 */
const WRITTEN = /\[\s*filed\s*:(?:"[^"]*"|[^\]"])*\]?/gi;

/** The reply without any written-out save line, and how many things those lines said were saved. */
export function readReply(reply: string | null): { text: string | null; written: boolean; claimed: number } {
  const lines = reply?.match(WRITTEN) ?? [];
  if (!lines.length) return { text: reply, written: false, claimed: 0 };
  const claimed = lines.reduce((n, l) => n + Math.max(1, l.match(/"[^"]*"/g)?.length ?? 0), 0);
  const text = reply!.replace(WRITTEN, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text: text || null, written: true, claimed };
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
