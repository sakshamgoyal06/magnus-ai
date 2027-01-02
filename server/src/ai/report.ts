import { z } from "zod";
import type { BrainInput, BrainOutput } from "./brain.js";
import { FILES } from "./reading.js";
import { claimsSave, overclaims, readReply } from "./receipts.js";

/**
 * Magnus ends every answer with a short report the app can check: what kind of answer it was, and how many
 * things they asked him to save or change. The app compares that with what he really did, so a forgotten save
 * is caught whatever words he used. The report itself never reaches the person.
 */
export const Report = z.object({
  outcome: z.enum(["saved", "answered", "question", "need_more"]),
  things: z.number().int().min(0).max(200),
});
export type Report = z.infer<typeof Report>;

export const REPORT = {
  name: "report",
  description:
    "Call this once, last, in EVERY answer, also when you only talked. It tells the app what you did, so it can check nothing was lost. It saves nothing itself.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["outcome", "things"],
    properties: {
      things: {
        type: "integer",
        description: "How many separate things this message asks you to save or change, counted from their message, not from your calls. One thing with its details (a book and its author, a person and their birthday, pages read) is 1. In a photo or a list, count every entry. 0 when they only talk or ask. Leave out what is already saved and what you must not keep.",
      },
      outcome: {
        type: "string", enum: ["saved", "answered", "question", "need_more"],
        description: "saved: you called a tool for every one of those things. answered: they asked or talked, nothing to save. question: you need their answer before you can save it, and your reply asks for it. need_more: you need something you weren't given, or can't do all of it.",
      },
    },
  },
} as const;

export const REPORT_NOTE = `Finishing an answer:
- Only tool calls save or change anything. Make the call for every single thing they asked for, in this same answer. Ten books in a photo are ten save_item calls.
- The app tells them what was saved, from what was really stored. Never say yourself that something is saved, added, noted, set, moved or changed, or that you will do it. If there is nothing else worth saying, write nothing.
- Everything you have to say comes first, as plain text. Then your tool calls. Then report, last, always.`;

/** These only show something or ask; they don't save what was asked for. */
const ASKS = new Set(["find_place", "guess_likes"]);

/** How many of the asked things the tool calls cover. */
export const didThings = (out: BrainOutput) => out.actions.filter((a) => !ASKS.has(a.tool)).length;

export type Doubt = "refused" | "invalid" | "empty" | "written" | "claimed" | "need_more" | "short" | "no_report" | "unknown_id";

/**
 * Could this message hold more than one thing? He sometimes counts one thing with its details as two, and asking
 * Sonnet again for "read 30 pages of Sapiens" would only cost money.
 */
const holdsSeveral = (input?: BrainInput) =>
  !input || input.images.length > 0 || /[,;\n&+]|\b(and|aur|also|plus|then|phir|these|those|them|both|all|two|three|sab|dono)\b/i.test(input.text ?? "");

/** Why this answer can't be trusted, or null. Plain code: no second model call. */
export function doubt(out: BrainOutput, input?: BrainInput): Doubt | null {
  if (out.refused) return "refused";
  if (out.invalid > 0) return "invalid";
  if (out.report?.outcome === "need_more") return "need_more";
  const did = didThings(out);
  if (out.report && out.report.outcome !== "question" && out.report.things > did && (!did || holdsSeveral(input))) return "short";
  if (out.report?.outcome === "saved" && !did) return "short";
  if (!out.actions.length && !out.reply) return "empty";
  // No count to compare with: a photo, or several things asked for and at most one done, is worth a second look.
  if (input && !out.report && (input.images.length > 0 || (did < 2 && holdsSeveral(input) && FILES.test(input.text ?? "")))) return "no_report";
  if (overclaims(readReply(out.reply).claimed, out.actions)) return "written";
  // The wording check stays behind the report, for an answer that left it out.
  if (!out.actions.length && claimsSave(out.reply)) return "claimed";
  if (input && madeUpId(out, input)) return "unknown_id";
  return null;
}

/** A change to an item he was never shown would quietly do nothing. */
function madeUpId(out: BrainOutput, input: BrainInput): boolean {
  const ids = out.actions.flatMap((a) => (a.tool === "update_item" || a.tool === "move_item" || a.tool === "tag_people" ? [a.input.item_id] : []));
  if (!ids.length) return false;
  const { images: _images, stream: _stream, ...rest } = input;
  const seen = JSON.stringify(rest);
  return ids.some((id) => !seen.includes(id));
}
