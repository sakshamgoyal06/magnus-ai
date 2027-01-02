# Chat (the conversation with Magnus)

How the Chat tab behaves, and why. The composer itself (growing field, dictation, photos) is in [chat-box.md](chat-box.md).

## What the Claude app does, and what we copy

Checked against the Claude iOS/Android apps and their public feature requests (Dec 2026). Same patterns show up in ChatGPT, Gemini and WhatsApp.

| Claude app | LifeOS |
| --- | --- |
| Answers stream in word by word, with a soft indicator before the first word | Yes. Text messages go to `POST /v1/captures/stream` (server-sent events). Three pulsing dots until the first word, then the words with a dot at the end |
| Stop button (■) while it answers; what was written stays | Yes. The main button of the chat box turns into ■ while Magnus answers and the box is empty. The partial answer stays, marked "Stopped. Nothing was saved.", with Retry |
| Copy, thumbs up/down and Retry under each answer | Yes. Thumbs down asks "What was off?" (chips + optional note). Feedback is saved with the capture on the server |
| Long-press a message: Copy, Select text, Edit (yours), Retry, Share | Yes, as a bottom sheet with a preview and the time |
| Edit a sent message, then the answer is redone | Yes. Edit puts the words back in the chat box with an "Editing your message" bar; sending makes a new version. Whatever the old answer saved is undone, so nothing is filed twice |
| Retry (regenerate) | Yes. Same words, new answer, old answer's cards undone |
| ‹ 1/2 › to switch between versions | Yes, under your message. Old versions are kept on the phone; their cards show as undone |
| Answers are full-width text with formatting; your messages are bubbles | Yes. Bold, italic, inline code, links, lists, quotes, headings, code blocks with their own Copy |
| Scroll up while it answers and it doesn't yank you back; a ↓ button returns you | Yes. The list follows new words only while you're at the bottom |
| Opens on the newest message | Yes, always. The list is inverted, so the newest message is where it starts, not somewhere it scrolls to. Opening Chat from another tab, tapping Chat again, or coming back to the app after a minute also goes there. Back from a page you opened from a card keeps your place |
| Composer rides the keyboard smoothly; bottom tabs hide behind the keyboard | Yes, with `react-native-keyboard-controller` (frame-by-frame). Swipe down on the list to drag the keyboard away |
| Tap a photo to see it full screen | Yes, with swipe between photos |
| Day separators instead of a time on every bubble | Yes ("Today", "Yesterday", "Monday", "3 Dec"). The time is in the long-press sheet |
| Older messages load as you scroll up | Yes, from the phone first, then the server |
| Starter prompts on an empty chat | Yes; tapping one puts it in the box |
| Haptics on long-press, copy, version switch | Yes |
| "Copied" toast | Yes |

Not copied: Claude's voice mode (Magnus has dictation, see chat-box.md), artifacts, projects, model picker, branching the whole conversation after an edit (LifeOS keeps later messages as they are, since each message is its own capture).

## How it works

- **Streaming.** `canStream()` in `app/src/lib/api.ts`: typed or dictated words with no photo, recording or link. Those go to `/v1/captures/stream` via `expo/fetch`, which can read a response as it arrives. Events: `start`, `text {d}`, `reset` (the cheap model's answer is replaced by Sonnet's; start the text over), `done {CaptureResult}` (sent only after the database commit), `error`. Photos, recordings and links still use the plain `/v1/captures` upload and show the thinking dots.
- **Same safety as before.** Every message still goes through the offline outbox first. A dropped connection mid-answer is retried; the server is idempotent on `clientId`, so nothing is saved twice.
- **Stop.** The app aborts the request; the server sees the connection close and aborts the Claude call, so no tokens are wasted and nothing is filed. The outbox entry is removed so it isn't sent again.
- **Versions.** Each version is its own capture. The newer row points at the older one (`replaces`), the older one is `hidden`. Edit and Retry call the existing undo for the old capture. Chat context on the server already skips undone captures, so Magnus doesn't see the old version.
- **Live text** is kept in memory (`app/src/lib/live.ts`), not SQLite, and redrawn at most ~25 times a second. Only the final answer is saved.

## Server

- `POST /v1/captures/stream` `{ clientId, kind: "text" | "voice", text, capturedAt? }`: server-sent events as above.
- `POST /v1/captures/:id/feedback` `{ rating: "up" | "down" | null, note? }`: stored in `captures.result.feedback`. `GET /v1/captures` returns `feedback`.
- No database migration: both live in existing columns.

## Your coming calendar

Each message carries the phone's calendar for today and the next 14 days (`calendarAhead` on `/captures` and
`/captures/stream`), so "am I free on Thursday?" has an answer. `app/src/lib/calendarAhead.ts` picks what to send,
`server/src/domain/phoneCalendar.ts` turns it into one line per busy day. It is used for that one answer and never stored.

- `through` is the last day read in full. Magnus is told he can't see past it, so a cut-off day never looks free.
- No calendar access, none chosen, or a slow read sends nothing, which is different from an empty calendar.
- `calendar` (today only) stays as it was: the day plan for a task dump uses it.

## Saves are never told in Magnus's own words

Only a tool call saves something. Magnus's history used to show his past saves as `[filed: list_item "…"]` inside his own replies, and he began writing that line instead of calling the tool, so the reply claimed a save that never happened. Now (`server/src/ai/receipts.ts`):

- What a turn saved comes from its cards and is told as an app note in the next user message, never in an assistant message.
- A reply that writes out more saves than it made goes to Sonnet. If that fails too, the person is told it wasn't saved.
- Any written-out save line is removed before the reply is stored.
- "I've added it" in ordinary words, with no tool call behind it, also goes to Sonnet. Whatever the model, `captures.ts` has the last word: if the message changed nothing and the reply claims a save, the reply says nothing was saved and the capture keeps `result.falseClaim`.
- An answer that runs out of room says some may be missing.

## How an answer is checked

Magnus talks; the app checks and confirms. Nothing here costs an extra AI call unless a check fails.

1. **What he reads** (`server/src/ai/reading.ts`). A short core always, and a pack (money, places, trips, routines, goals, journal and life, modes, calendar, people) only when the words touch it. In the replay of 2 January 2027 this cut a message from about 23,000 tokens to 13,000. Talking a dump through, the bedtime dump, and every second try read everything.
2. **What he can find** (`server/src/domain/meaning.ts`, RAG). Word search and search by meaning run together over things, journal entries and earlier messages. The meaning model (multilingual MiniLM, 113 MB) runs on our own server in a process of its own that stops after 10 quiet minutes, so nothing is sent anywhere and there is no cost per message. Vectors are kept in memory by their text: no table, nothing to go stale. Everyday Hinglish words get their English added for the search only. Past about 2,000 things, move the vectors to pgvector.
3. **What he says he did** (`server/src/ai/report.ts`). Every answer ends with a report: saved, answered, question or need more, and how many things were asked for. Plain code compares it with his tool calls. Fewer saves than things, a made-up id, a call that doesn't validate, a claim with nothing behind it or "need more" sends the message to Sonnet once, with everything to read and the title of every stored thing.
4. **What was saved** (`server/src/domain/confirm.ts`). Only the app says it, from stored cards. His own "I've added it" is taken out. If things are still missing after the second try, the reply says how many.

**Saves written as text.** The same replay showed the everyday model often writes a list or yes/no inside quotes (`"true"`). The check refused those, so most of its saves were thrown away and done again by Sonnet. `brain.ts` (`mended`) now unwraps them, and drops a broken extra rather than the thing.

**Counting failures.** A failed check is kept on the capture, so this tells how it is going:

```sql
select captured_at::date as day, count(*) as messages, count(result -> 'check') as checked_again,
       count(*) filter (where result -> 'check' ->> 'left' is not null) as still_wrong
from captures where status = 'processed' group by 1 order by 1 desc limit 14;
```

**Testing it.** `npx vitest run` is free. With `LIFEOS_MEANING_DIR` set (`node scripts/fetch-model.mjs models/meaning`) it also runs the real meaning model on 24 questions. Replaying messages on the live AI costs money: only when really needed, and only after asking Saksham.
