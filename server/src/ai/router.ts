import type { Brain, BrainInput, BrainOutput } from "./brain.js";
import { fastPath } from "./fastpath.js";
import { trimmed } from "./reading.js";
import { overclaims, readReply } from "./receipts.js";
import { doubt } from "./report.js";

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

const STEADY = new RegExp(
  "\\b(every ?day|everyday|daily|every (single )?(morning|evening|afternoon|night|week|weekday|weekend|mon|tues|wednes|thurs|fri|satur|sun)(day)?s?|" +
  "roz|rozana|har (din|subah|shaam|raat|hafte|som|mangal|budh|guru|shukra|shani|itwar|ravi)\\w*|weekdays|weekends|" +
  "(once|twice|thrice|\\d|two|three|four|five|six)( times| days|x)? (a|per|in a) week|routines?|habits?|rituals?|my (whole |entire )?schedule|" +
  "over-?schedul\\w+|unrealistic|realistic|(typical|normal) (day|week)|too (crowded|packed|full))\\b", "i");

/**
 * They're describing how their days go ("gym in the morning, reading in the evening, work in the
 * afternoon"), not unloading today's tasks. That's a routine to set up and weigh, not a dump to coach.
 */
export function talksRoutine(text: string | null): boolean {
  const t = text ?? "";
  if (STEADY.test(t)) return true;
  if (/\b(today|tonight|tomorrow|aaj|kal|this (morning|afternoon|evening))\b/i.test(t)) return false;
  const parts = new Set([...t.matchAll(/\b(?:in|during) the (morning|afternoon|evening)s?\b|\bat (night)\b/gi)].map((m) => (m[1] ?? m[2])!.toLowerCase()));
  return parts.size >= 2;
}

export function needsSmart(input: BrainInput): string | null {
  const text = input.text ?? "";
  if (input.coach === "start" || input.coach === "continue" || (isTaskDump(input) && !talksRoutine(text))) return "dump";
  if (input.coach === "quick") return "multi";
  // One plain habit is easy; setting up or judging a whole day needs the better model.
  if (talksRoutine(text) && (countAsks(text) >= 2 || wordCount(text) > 12 || /\?/.test(text))) return "routine";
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

    // Talking a dump through and emptying the mind at night need the whole picture, and are never tried twice.
    if (input.coach === "start" || input.coach === "continue" || input.coach === "bed" || needsSmart(input) === "dump") {
      // The index is for finding one thing; a dump already gets what is on their plate.
      const out = await this.tiers.smart.process({ ...input, index: null });
      const why = input.coach === "start" || input.coach === "continue" ? null : doubt(out, input);
      return { ...honest(out), ...(why ? { check: { why, retried: false, left: why } } : {}) };
    }

    const first = await (needsSmart(input) ? this.tiers.smart : this.tiers.fast).process(trimmed(input));
    // Checked by code against what he says was asked (report.ts). Anything off, and Sonnet answers again with
    // everything to read: a declined request, a call that didn't validate, fewer saves than things asked for,
    // something he needed and wasn't given, or "I've added it" with nothing behind it.
    const why = doubt(first, input);
    if (!why) return honest(first);
    input.stream?.onReset();
    const second = await this.tiers.smart.process(input);
    return { ...honest(second), usage: sum(first.usage, second.usage), check: { why, retried: true, left: doubt(second, input) } };
  }
}

/** A written-out save line never reaches the person. If it claimed more than was saved, say so plainly. */
function honest(out: BrainOutput): BrainOutput {
  const { text, written, claimed } = readReply(out.reply);
  if (!written) return out;
  if (!overclaims(claimed, out.actions)) return { ...out, reply: text };
  return { ...out, reply: out.actions.length ? "I only saved part of that: what's on the cards. Please send the rest again." : "I didn't manage to save that. Please send it again." };
}

function sum(a?: BrainOutput["usage"], b?: BrainOutput["usage"]) {
  if (!a) return b;
  if (!b) return a;
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0) };
}
