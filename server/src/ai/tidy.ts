import Anthropic from "@anthropic-ai/sdk";

/**
 * Voice notes come from the phone's free Google recognizer, which mishears Hinglish ("parso" →
 * "Paris so"), names and amounts. Before a voice note is filed, Haiku tidies the words: misheard
 * words fixed, names spelled the way he has them, punctuation added. Nothing translated, no script
 * changed, nothing added. If the answer doesn't look like the same note, the original is kept.
 */
export interface TidyInput {
  text: string;
  /** Names and words he uses: people, places, his lists. */
  terms: string[];
}
export interface TidyOutput { text: string; model: string | null; usage: { input: number; output: number } | null }
export interface VoiceTidier { tidy(input: TidyInput): Promise<TidyOutput> }

export const TIDY_SYSTEM = `You clean up one voice note that a phone's speech recognizer typed out. The speaker is Indian and mixes English and Hindi (Hinglish) in one sentence.

Return the same note with only these fixes:
- Words the recognizer misheard: Hindi words typed as English look-alikes ("Paris so" → "parso", "but je" → "baje", "car na" → "karna"), wrong homophones, split or joined words.
- Names and words from the KNOWN list spelled exactly as listed, when that is clearly what was said.
- Numbers, amounts and times as digits (₹450, 6 pm, 3rd).
- Punctuation and capital letters.

Never:
- translate anything, or change script (Roman Hindi stays Roman, Devanagari stays Devanagari);
- add, drop or reorder ideas, or answer, comment or explain;
- "improve" wording that was already fine.

If you are not sure a word was misheard, leave it. Reply with the tidied note only, nothing else.`;

/** Below this many words there is too little to fix, and too much risk of changing meaning. */
const MIN_WORDS = 3;

export function shouldTidy(text: string | null | undefined): text is string {
  if (!text) return false;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return words >= MIN_WORDS && text.length <= 4000;
}

/**
 * Keep Haiku's version only if it still looks like the same note: not empty, about the same
 * length, no explanation wrapped around it.
 */
export function acceptTidy(original: string, tidied: string | null | undefined): string {
  const t = (tidied ?? "").trim().replace(/^["“](.*)["”]$/s, "$1").trim();
  if (!t) return original;
  const ratio = t.length / Math.max(1, original.trim().length);
  if (ratio < 0.6 || ratio > 1.5) return original;
  if (/^(here'?s|sure|tidied|corrected|the (tidied|corrected) note)\b/i.test(t)) return original;
  return t;
}

export function tidyPrompt(input: TidyInput): string {
  const known = [...new Set(input.terms.map((t) => t.trim()).filter((t) => t && t.length <= 40))].slice(0, 150);
  return `${known.length ? `KNOWN: ${known.join(", ")}\n\n` : ""}NOTE:\n${input.text}`;
}

export class ClaudeTidier implements VoiceTidier {
  private client: Anthropic;
  constructor(private opts: { apiKey?: string; model: string; timeoutMs?: number }) {
    this.client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  }

  async tidy(input: TidyInput): Promise<TidyOutput> {
    const res = await this.client.beta.messages.create(
      {
        model: this.opts.model,
        max_tokens: Math.min(4000, 200 + Math.ceil(input.text.length / 2)),
        output_config: { effort: "low" },
        // Copying a note with small fixes needs no thinking, and thinking is most of the wait.
        thinking: { type: "disabled" },
        system: [{ type: "text", text: TIDY_SYSTEM, cache_control: { type: "ephemeral", ttl: "1h" } }],
        messages: [{ role: "user", content: tidyPrompt(input) }],
      },
      // Filing waits for this, so it must be quick; on a timeout the original words are used.
      { timeout: this.opts.timeoutMs ?? 6_000, maxRetries: 0 },
    );
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
    return {
      text: acceptTidy(input.text, text),
      model: res.model,
      usage: { input: res.usage.input_tokens, output: res.usage.output_tokens },
    };
  }
}
