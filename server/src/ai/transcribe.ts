export interface Transcript {
  text: string;
  language: string | null;
}

export interface Transcriber {
  transcribe(audio: Buffer, mimeType: string): Promise<Transcript>;
}

/**
 * ElevenLabs Scribe: handles Hindi, English and code-switched Hinglish in one pass and keeps the
 * words as spoken (Devanagari or Roman). The language is detected, not set.
 */
export class ElevenLabsTranscriber implements Transcriber {
  constructor(private apiKey: string, private model = process.env.ELEVENLABS_STT_MODEL ?? "scribe_v1") {}

  async transcribe(audio: Buffer, mimeType: string): Promise<Transcript> {
    const form = new FormData();
    form.append("model_id", this.model);
    form.append("tag_audio_events", "false");
    form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), `capture.${mimeType.split("/")[1] ?? "m4a"}`);
    const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": this.apiKey },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`Speech to text failed (${res.status})`);
    const body = (await res.json()) as { text?: string; language_code?: string };
    return { text: (body.text ?? "").trim(), language: body.language_code ?? null };
  }
}
