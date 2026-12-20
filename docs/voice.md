# Voice

Voice notes use the phone's free Google recognizer (`app/src/lib/dictation.ts`): words typed out
live, sent as text with `kind: "voice"`.

Before a voice note is filed, Haiku tidies it (`server/src/ai/tidy.ts`, called from
`processCapture`):

- fixes words the recognizer misheard (Hinglish typed as English look-alikes, homophones),
- spells his people (names and aliases), list names, and recent item people/places as he has them,
- writes amounts and times as digits, adds punctuation.

It never translates or changes script, and never adds or drops ideas. If Haiku's answer is empty,
much shorter or longer, or wrapped in an explanation, or the call fails or takes over 6 s, the
note is filed as heard. Notes under 3 words are left alone. Typed text is never touched.

What's stored: `captures.text` is the tidied note (what Magnus and the items see); the
recognizer's own words are kept in `captures.result.heard`. The response carries `tidied` when
the words changed. Cost is recorded in `ai_usage` as `voice_tidy` (a fraction of a paisa a note).

Server only, so it works with the APK already installed. Railway `LIFEOS_VOICE_TIDY=off` turns it off.
Journal voice entries are not tidied (the journal's own Haiku pass reads them).

History: Soniox live voice (PR 37) was reverted in PR 41 as too costly.
