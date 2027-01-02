import type Anthropic from "@anthropic-ai/sdk";
import type { ChatTurn } from "../domain/chatContext.js";

/**
 * Only a tool call saves something. Magnus once saw his past saves as "[filed: list_item "Dune"]" in his own
 * earlier replies, and started writing that line instead of calling the tool: the reply said the book was
 * added, and nothing was. So his history never shows a save as his own words, and a reply that still
 * contains such a line is never trusted.
 */
// Without its closing bracket it ends at the end of that line, so the rest of the reply stays.
const WRITTEN = /\[\s*filed\s*:(?:(?:"[^"\n]*"|[^\]\n"])*\]|[^\n]*)/gi;

/**
 * The things one written line lists. With quoted titles, a new one starts at a comma before `type "`, so commas
 * and quotes inside a title don't split it.
 */
const entries = (line: string) => {
  const body = line.replace(/^\[\s*filed\s*:|\]$/gi, "").trim();
  return body.split(body.includes('"') ? /,\s*(?=(?:[a-z_]+\s+)?"|spend\b)/ : ",").map((e) => e.trim()).filter((e) => e && !/^url\b/i.test(e));
};

/** The reply without any written-out save line, and the things those lines said were saved. */
export function readReply(reply: string | null): { text: string | null; written: boolean; claimed: string[] } {
  const lines = reply?.match(WRITTEN) ?? [];
  if (!lines.length) return { text: reply, written: false, claimed: [] };
  const claimed = lines.flatMap(entries);
  const text = reply!.replace(WRITTEN, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text: text || null, written: true, claimed };
}

/** Passes live text on as it's written, leaving out a written-out save line so it never flashes on screen. */
export function hideWritten(onText: (d: string) => void): { text: (d: string) => void; end: () => void } {
  let held = "";
  const drain = (last: boolean) => {
    for (;;) {
      const at = held.indexOf("[");
      if (at < 0) { if (held) onText(held); held = ""; return; }
      if (at > 0) { onText(held.slice(0, at)); held = held.slice(at); }
      if (/^\[\s*filed\s*:/i.test(held)) {
        // Known once its line is over.
        const end = held.indexOf("\n");
        if (end < 0 && !last) return;
        const line = end < 0 ? held : held.slice(0, end);
        held = line.replace(WRITTEN, "") + (end < 0 ? "" : held.slice(end));
      } else if (!last && /^\[\s*(f(i(l(ed?)?)?)?)?\s*$/i.test(held)) return; // may still become one
      else { onText("["); held = held.slice(1); }
    }
  };
  return { text: (d) => { held += d; drain(false); }, end: () => drain(true) };
}

const SPENDS = new Set(["log_spend", "edit_spend"]);
const NOT_SAVES = new Set(["find_place", "guess_likes", "journal_candidate"]);

/** The reply lists more saves than its tool calls make. A spend can't stand in for a list item, or the other way round. */
export function overclaims(claimed: string[], actions: { tool: string }[]): boolean {
  const spends = claimed.filter((c) => /^spend\b/i.test(c)).length;
  return spends > actions.filter((a) => SPENDS.has(a.tool)).length
    || claimed.length - spends > actions.filter((a) => !SPENDS.has(a.tool) && !NOT_SAVES.has(a.tool)).length;
}

const DID = "added|saved|set|filed|logged|noted|put|removed|moved|dropped|marked|updated|fixed|created|scheduled|deleted|pinned|changed";
const DO = "add|save|set|file|log|note|put|remove|move|drop|mark|update|fix|create|schedule|delete|pin|change";
/** Said as done. A bare "Put…" or "Set…" at the start is usually advice, so those need more around them. */
const DONE = [
  new RegExp(`\\bI(?:['\u2019]ve| have) (?:(?:also|already|now|just) )*(?:${DID})\\b`, "i"),
  new RegExp(`^\\W*(?:(?:done|okay|ok|got it)[,.!:]? )(?:${DID})\\b`, "i"),
  new RegExp(`^\\W*(?:${DID.replace("set|", "").replace("put|", "")})\\b`, "i"),
  /^\W*(?:reminder|alarm) (?:is )?set\b/i,
  /\bnow (?:on|in) your [\w -]*list\b/i,
  /\b(?:add|save|set|note|update) kar (?:diya|di|diye|liya)\b/i,
];
/** Said as about to happen: a claim too, unless it waits on something. */
const DOING = [
  new RegExp(`\\bI(?:['\u2019]ll| will) (?:(?:also|now|just) )*(?:${DO})\\b`, "i"),
  /^\W*(?:(?:done|okay|ok|got it)[,.!:]? )?(?:adding|saving) (?:it|that|this|these|those|them|both|all|now|(?:\S+ ){0,8}(?:to|in|on) (?:your|the|my)\b)/i,
  /\b(?:add|save|set|note|update) kar (?:dunga|deta)\b/i,
];
/** "I'll add it once you tell me" promises nothing yet. */
const CONDITION = /\b(?:if|once|when|after|until|unless|agar|jab)\b/i;

const claims = (s: string) => !/\?\s*$/.test(s) && (DONE.some((c) => c.test(s)) || (!CONDITION.test(s) && DOING.some((c) => c.test(s))));

/** The reply says, in ordinary words, that something was or is being saved or changed. */
export function claimsSave(reply: string | null): boolean {
  return (reply ?? "").split(/(?<=[.!?])\s+|\n+/).some(claims);
}

/** The reply without the sentences that say something was saved: the app says that itself, from what was stored. */
export function withoutClaims(reply: string | null): string | null {
  const text = (reply ?? "").split("\n").map((line) => line.split(/(?<=[.!?])\s+/).filter((s) => !claims(s)).join(" ")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return text || null;
}

/** When Magnus counted more things in the message than were stored. */
export const someMissing = (asked: number, did: number) =>
  `I counted ${asked} things there and saved ${did}. Check the cards and send me what's missing.`;

/** Added to a reply that claims a save when the message changed nothing. */
export const NOTHING_SAVED = "(Nothing was saved or changed from this message. If you wanted it saved, please send it again.)";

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
