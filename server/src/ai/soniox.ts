/**
 * Live voice: the app streams the mic straight to Soniox's real-time model (best Hinglish we
 * tested, ~$0.12 an hour). The long-lived SONIOX_API_KEY stays on the server; the app asks for a
 * temporary key that opens one stream, must be used within a minute, and stops after 15 minutes.
 */
export interface VoiceKey {
  apiKey: string;
  expiresAt: string;
  /** Where the app opens the WebSocket, and the model it asks for. */
  url: string;
  model: string;
}

export type VoiceKeyMinter = (clientRef: string) => Promise<VoiceKey>;

export const SONIOX_WS_URL = "wss://stt-rt.soniox.com/transcribe-websocket";
export const SONIOX_KEY_URL = "https://api.soniox.com/v1/auth/temporary-api-key";

export class VoiceKeyError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export function sonioxMinter(
  apiKey: string,
  opts: { model?: string; fetch?: typeof fetch; maxSessionSeconds?: number } = {},
): VoiceKeyMinter {
  const doFetch = opts.fetch ?? fetch;
  const model = opts.model ?? "stt-rt-v6";
  return async (clientRef) => {
    let res: Response;
    try {
      res = await doFetch(SONIOX_KEY_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          usage_type: "transcribe_websocket",
          expires_in_seconds: 60,
          single_use: true,
          max_session_duration_seconds: opts.maxSessionSeconds ?? 900,
          client_reference_id: clientRef,
        }),
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      throw new VoiceKeyError("Soniox didn't answer", 502);
    }
    if (!res.ok) {
      // 401: the Railway key is wrong. 429: Soniox limit. Either way the app falls back to the phone's recognizer.
      throw new VoiceKeyError(`Soniox refused the key request (${res.status})`, res.status === 429 ? 429 : 502);
    }
    const body = (await res.json()) as { api_key?: string; expires_at?: string };
    if (!body.api_key) throw new VoiceKeyError("Soniox sent no key", 502);
    return { apiKey: body.api_key, expiresAt: body.expires_at ?? new Date(Date.now() + 60_000).toISOString(), url: SONIOX_WS_URL, model };
  };
}
