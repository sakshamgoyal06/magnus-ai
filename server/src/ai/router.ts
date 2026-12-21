import type { Brain, BrainInput, BrainOutput } from "./brain.js";
import { fastPath } from "./fastpath.js";

/**
 * Cheapest tier that can do the job:
 *   0. plain code for "add X to watch", "buy milk, eggs" (no model call)
 *   1. Haiku for everyday captures: reminders, todos, a voice note, a shared link, one photo
 *   2. Sonnet when it's genuinely harder: long brain dumps, several photos, a message with more
 *      than one ask in it ("remind me to X and also Y, then Z"), a long voice note, or Haiku's
 *      answer didn't validate / was declined
 * Opus is not used for captures at all.
 */
export const LONG_INPUT_CHARS = 600;

/** A voice note longer than about 20 seconds (people speak ~2.5 words a second). */
export const LONG_VOICE_WORDS = 50;

/** A message with this many separate asks is a task dump: Magnus talks it through, not just files it. */
export const DUMP_ASKS = 4;

/**
 * "Here's everything on my plate": several things to do in one message, typed or said. These get a
 * talk-through (what has a clock, what doesn't, what to do first and the order after) on top of filing.
 * A link shared with a note is never a dump.
 */
export function isTaskDump(input: Pick<BrainInput, "text" | "sharedUrl">): boolean {
  if (input.sharedUrl) return false;
  return countAsks(input.text ?? "") >= DUMP_ASKS;
}

/** "Talk me through my day", "help me plan": they're asking for the coaching on what's already there. */
export function wantsCoaching(text: string | null): boolean {
  return /\b(talk me through|walk me through|help me (plan|prioriti[sz]e|organi[sz]e)|plan my (day|week)|organi[sz]e my (day|tasks|todos|to-dos)|prioriti[sz]e my)\b/i.test(text ?? "");
}

export function needsSmart(input: BrainInput): string | null {
  const text = input.text ?? "";
  if (input.coach === "start" || input.coach === "continue" || isTaskDump(input)) return "dump";
  if (input.coach === "quick") return "multi";
  if (text.length > LONG_INPUT_CHARS) return "long";
  if (input.images.length > 1) return "photos";
  if (input.via === "voice" && wordCount(text) > LONG_VOICE_WORDS) return "long-voice";
  if (countAsks(text) >= 2) return "multi";
  return null;
}

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Words that mark something to act on or keep, in English and Hinglish. */
const ASK = new RegExp(
  "\\b(remind|reminder|buy|get|book|call|add|need to|needs to|have to|has to|must|pay|send|schedule|plan|fix|clean|complete|finish|" +
  "order|email|mail|message|text|watch|read|deadline|meeting|appointment|todo|to do|note|save|list|bring|pick up|return|renew|" +
  "cancel|submit|apply|prepare|prep|practice|practise|rupees|rs|inr|karna|karni|karne|lena|leni|lana|lani|dekhna|dekhni|bhejna|kharidna|yaad)\\b|₹\\s?\\d|\\d+\\s?(rs|rupees|k)\\b",
  "i",
);

/**
 * How many separate asks a message seems to hold: it is cut into clauses at sentence ends, commas
 * and joining words ("and", "also", "then", "aur", "phir"), and each clause with an action word counts.
 * Cheap and rough on purpose: it only decides which model reads the message.
 */
export function countAsks(text: string): number {
  if (!text.trim()) return 0;
  const clauses = text
    .replace(/\b([ap])\.\s?m\.?/gi, "$1m") // "2:00 p.m." is one clause
    .replace(/(\d)\.(\d)/g, "$1$2")
    .split(/[.\n;!?]+|,|\b(?:and also|and then|after that|and|also|then|plus|aur|phir|uske baad)\b/i)
    .map((c) => (c ?? "").trim())
    .filter((c) => c.length > 2);
  return clauses.filter((c) => ASK.test(c)).length;
}

export class RoutedBrain implements Brain {
  constructor(private tiers: { fast: Brain; smart: Brain }) {}

  async process(input: BrainInput): Promise<BrainOutput> {
    const coded = fastPath(input);
    if (coded) return coded;

    if (needsSmart(input)) return this.tiers.smart.process(input);

    const fast = await this.tiers.fast.process(input);
    // Escalate only when the cheap answer can't be trusted: a declined request, or tool calls
    // that failed validation (some of what was said would be lost).
    // Also escalate when it said nothing at all: every message deserves an answer.
    if (fast.refused || fast.invalid > 0 || (!fast.actions.length && !fast.reply)) {
      input.stream?.onReset();
      const smart = await this.tiers.smart.process(input);
      return { ...smart, usage: sum(fast.usage, smart.usage) };
    }
    return fast;
  }
}

function sum(a?: BrainOutput["usage"], b?: BrainOutput["usage"]) {
  if (!a) return b;
  if (!b) return a;
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead };
}
