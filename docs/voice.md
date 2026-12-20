# Voice

Voice notes are typed out live as he talks and sent as text. Two engines:

| Engine | When | Notes |
| --- | --- | --- |
| Live (Soniox `stt-rt-v6`) | Server has `SONIOX_API_KEY`, phone online, setting is "Live" (default) | Best Hinglish in our tests, ~$0.12 an hour of talking. Hindi words come out in Devanagari, English in Roman; nothing is translated. |
| Phone (Google on-device) | Everything else | Free, works offline with the offline speech pack. |

How live voice works:

1. The app asks `POST /v1/voice/key`. The server calls Soniox with the long-lived key and returns a
   temporary key (`snx_temp_…`) that opens one stream, must be used within 60 s, and stops after
   15 minutes. Rate-limited to 20 a minute per session; refused while the daily AI budget is spent.
2. The app opens `wss://stt-rt.soniox.com/transcribe-websocket` with the key in the
   `Authorization` header, sends the start message (16 kHz mono `pcm_s16le`, language hints
   `en`+`hi`, his people/places and Hinglish words as `context.terms`), then streams mic audio
   from `expo-audio`'s `useAudioStream`.
3. Letting go sends an empty text frame; Soniox finalizes and sends `finished`.

Fallbacks: no key in 4 s (not set up, offline, over budget, Soniox down) → phone recognizer. If
the socket drops mid-note, the words so far are kept and the phone recognizer carries on.

Setting: You → Preferences → Voice: "Live (best for Hinglish)" or "Phone only".

Server variables: `SONIOX_API_KEY` (from console.soniox.com → API keys), optional `SONIOX_MODEL`
(default `stt-rt-v6`).

Code: `server/src/ai/soniox.ts`, `app/src/lib/soniox.ts` (pure helpers, unit tested),
`app/src/lib/dictation.ts` (`useDictation`).
