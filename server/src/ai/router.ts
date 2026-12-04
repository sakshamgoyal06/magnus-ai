import type { Brain, BrainInput, BrainOutput } from "./brain.js";
import { fastPath } from "./fastpath.js";

/**
 * Cheapest tier that can do the job:
 *   0. plain code for "add X to watch", "buy milk, eggs" (no model call)
 *   1. Haiku for everyday captures: reminders, todos, a voice note, a shared link, one photo
 *   2. Sonnet when it's genuinely harder: long brain dumps, several photos, or Haiku's answer
 *      didn't validate / was declined
 * Opus is not used for captures at all.
 */
export const LONG_INPUT_CHARS = 600;

export function needsSmart(input: BrainInput): string | null {
  if ((input.text?.length ?? 0) > LONG_INPUT_CHARS) return "long";
  if (input.images.length > 1) return "photos";
  return null;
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
