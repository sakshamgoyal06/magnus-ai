/**
 * Soniox real-time speech-to-text, the pieces that don't touch the phone: the start message,
 * joining tokens into words, and the mic level. Kept free of React Native so it can be unit tested.
 *
 * Soniox writes what it hears: Hindi words in Devanagari, English in Roman. Nothing is translated.
 */

export interface VoiceKey { apiKey: string; expiresAt: string; url: string; model: string }

export interface SonioxToken { text: string; is_final?: boolean }
export interface SonioxMessage {
  tokens?: SonioxToken[];
  finished?: boolean;
  error_code?: number;
  error_type?: string;
  error_message?: string;
}

/**
 * The first message on the socket. Hindi and English are both hinted (Hinglish switches mid
 * sentence); the chosen voice language goes first. `terms` are names and words to spell right.
 */
export function sonioxConfig(o: { model: string; sampleRate: number; lang: "en-IN" | "hi-IN"; terms: string[] }) {
  return {
    model: o.model,
    audio_format: "pcm_s16le",
    sample_rate: o.sampleRate,
    num_channels: 1,
    language_hints: o.lang === "hi-IN" ? ["hi", "en"] : ["en", "hi"],
    enable_endpoint_detection: false,
    context: {
      general: [
        { key: "domain", value: "Personal voice notes: tasks, reminders, journal, spends" },
        { key: "language", value: "Indian English, Hindi and Hinglish mixed in one sentence" },
      ],
      terms: o.terms.slice(0, 100),
    },
  };
}

/** Control tokens Soniox puts in the stream (`<fin>` after finalize, `<end>` at an endpoint). */
const CONTROL = /^<(fin|end)>$/;

/**
 * Final tokens arrive once and are kept; non-final ones are replaced by each message.
 * Tokens carry their own spaces, so they are joined as-is.
 */
export class TokenJoiner {
  private final = "";
  private pending = "";
  apply(tokens: SonioxToken[]): { finals: string; interim: string } {
    let pending = "";
    for (const t of tokens) {
      if (!t.text || CONTROL.test(t.text)) continue;
      if (t.is_final) this.final += t.text;
      else pending += t.text;
    }
    this.pending = pending;
    return this.view();
  }
  view() { return { finals: tidy(this.final), interim: tidy(this.pending) }; }
  /** Everything heard so far, including words not yet final. */
  text() { return [tidy(this.final), tidy(this.pending)].filter(Boolean).join(" "); }
  reset() { this.final = ""; this.pending = ""; }
}

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * 16-bit PCM → the same scale the phone recognizer's volume uses (about -2 silent to 10 loud),
 * so the level ring looks the same with either engine.
 */
export function pcm16Level(buf: ArrayBuffer): number {
  const s = new Int16Array(buf, 0, Math.floor(buf.byteLength / 2));
  if (!s.length) return -2;
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
  const rms = Math.sqrt(sum / s.length) / 32768;
  if (rms <= 0) return -2;
  const db = 20 * Math.log10(rms); // about -60 (quiet room) to -10 (talking close)
  return Math.max(-2, Math.min(10, ((db + 55) / 45) * 12 - 2));
}

/** A Soniox error message in words he can act on. */
export function sonioxProblem(m: SonioxMessage): string {
  if (m.error_code === 401) return "Live voice key was refused.";
  if (m.error_code === 402 || m.error_code === 429) return "Live voice is out of credit or busy.";
  if (m.error_code === 408) return "Live voice timed out.";
  return m.error_message ? `Live voice stopped: ${m.error_message}` : "Live voice stopped.";
}
