# LifeOS architecture

## Pieces

| Piece | Tech | Notes |
|---|---|---|
| Android app (`app/`) | Expo, React Native, TypeScript, expo-router | Four tabs (Today, Chat, Journal, Lists) with the capture bar on every tab but Journal. Local SQLite holds the capture queue and a cache of items, so capture and reminders work offline. |
| Server (`server/`) | Node 22, TypeScript, Express | Takes captures, calls the speech model and Claude, saves items, runs the daily jobs. Deployed as its own Railway service. |
| Database (`supabase/`) | Postgres on its own Supabase project | Tables: items, goals, season, focus, day_log, sessions, modes, interests, captures. |
| AI | Claude (Anthropic API) | One call per capture returns tool calls (add item, reminder, event, moment, list item, follow up, decision, set mode). Photos go to Claude directly. |
| Speech | A transcription model that handles Hindi, English and Hinglish | Audio is transcribed first; the transcript goes to Claude with the original words kept. |
| Calendar | Google Calendar, one account | Read and write, through the server. |
| Reminders | Local notifications on the phone | Scheduled on the device so they fire offline. |

## Capture flow

1. The app writes the capture (text, audio file or photo) to the local queue and shows a waiting card.
2. When online, it posts the capture to `POST /v1/captures` with a client id, so a retry never saves twice.
3. The server transcribes audio, sends text and photos to Claude with today's context, and applies the returned tool calls.
4. The server returns the saved items as action cards. The app schedules any reminders locally.
5. Edit and Undo call the item endpoints; Undo deletes or restores exactly what the capture made.

## Item status

Every item has a status: `active`, `doing`, `paused`, `done` or `dropped`. Paused items carry a reason and a resume trigger (a date, a mode ending, or a person replying). Paused items are never overdue. Life modes (minimum viable day, sick, crunch, away, low mood) pause what they hold back and expire on their end date.

## Build order (one PR each)

1. Repo cleanup (this layout, archive).
2. Server and schema.
3. App shell: tabs, capture bar, themes, sign-in.
4. Capture end to end with the offline queue.
5. Joy lists, status and progress, rating, Surprise me, Notion import.
6. Today, What now?, Pomodoro, local reminders, resume triggers.
7. Goals and priorities setup, life modes.
8. Share to LifeOS (needs a development build, not Expo Go).
