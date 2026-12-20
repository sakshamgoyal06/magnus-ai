import { describe, expect, it } from "vitest";
import { sonioxMinter, SONIOX_KEY_URL, VoiceKeyError } from "./soniox.js";

describe("sonioxMinter", () => {
  it("asks for a one-stream, one-minute key with the server's key and returns it", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const mint = sonioxMinter("sk-long-lived", {
      fetch: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return new Response(JSON.stringify({ api_key: "snx_temp_abc", expires_at: "2026-12-20T12:00:00Z" }), { status: 201 });
      }) as unknown as typeof fetch,
    });
    const key = await mint("user-1");
    expect(key).toEqual({ apiKey: "snx_temp_abc", expiresAt: "2026-12-20T12:00:00Z", url: "wss://stt-rt.soniox.com/transcribe-websocket", model: "stt-rt-v6" });
    expect(seen!.url).toBe(SONIOX_KEY_URL);
    expect((seen!.init.headers as Record<string, string>).authorization).toBe("Bearer sk-long-lived");
    expect(JSON.parse(seen!.init.body as string)).toEqual({
      usage_type: "transcribe_websocket", expires_in_seconds: 60, single_use: true, max_session_duration_seconds: 900, client_reference_id: "user-1",
    });
  });

  it("turns Soniox refusals and network failures into VoiceKeyError", async () => {
    const refused = sonioxMinter("bad", { fetch: (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch });
    await expect(refused("u")).rejects.toBeInstanceOf(VoiceKeyError);
    const down = sonioxMinter("k", { fetch: (async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch });
    await expect(down("u")).rejects.toThrow(/didn't answer/);
  });
});
