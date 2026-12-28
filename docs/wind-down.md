# Journal and closing the day

Saksham, 23 Dec 2026: the journal went unseen, an entry got no real answer, nothing nudged them to write, and
"Close the day" only cleared the to-do list.

## What it does

- **Journal is a tab**: Today · Chat · Journal · Lists. Its page leads with the composer, then how it's going
  (days written out of the last 14, the weather strip, lighter or heavier than last week), then one group per day.
- **Every entry gets an answer**: two to four sentences on the day as they told it, using what LifeOS knows
  about that day. If Claude can't be reached the words are kept, and an hourly job reads them later.
- **Close the day** (`/close-day`) has four steps: look back, what's still open, how it was, Magnus's review.
  Always dark. The second step is left out when nothing is open, and every step can be skipped.
- **One evening nudge**, 10 pm by default, changed in Settings or on the last page. It skips a day already closed.
- Today has a journal card all day, and Close the day at the top from two hours before the nudge.

- **Two boxes in the third step** (Saksham, 24 Dec): "Today's journal" becomes the day's entry, and "Empty your head"
  goes to Magnus to file. They stay apart so to-dos don't end up in the journal. The dump is saved whole with no
  questions back (`coach: "bed"`), unlike a daytime task dump, and the last page shows where each thing went.

- **Moments live in the Journal** (Saksham, 24 Dec). "Add a moment" sits beside "Close the day": one line, typed or said,
  and a pillar if you like. An entry is how the day went and Magnus answers it; a moment is one small thing, saved as it
  is with no model. Each day shows its moments under its entries. The phone picks the moment's id (`POST /v1/moments`),
  so it works offline. Camera and Gallery sit in the form (up to 10 photos, words optional; a photo alone is titled
  "Photo"). Photos are kept on the phone, shown from there, and sent after the moment itself (outbox op `itemPhoto`).

- **Photos in the third step** (Saksham, 27 Dec). "Photos from today" takes up to 10 from Camera or Gallery, with a line
  about them if you like. They are kept as one moment when the day is closed (same path as "Add a moment"), before
  Magnus writes the review, so the review can mention it. Until then they wait in the draft on the phone.

- **Photos on an entry's page** (Saksham, 28 Dec). "Photos from this day" shows every photo kept with that day's moments,
  with Camera and Gallery beside them. New ones join the day's photo-only moment, or start one dated to that day, so they
  also show in the Journal. Removing the last photo of a photo-only moment removes the moment.

## How it works

- `server/src/domain/dayReview.ts` collects one day by code: done, focus, events, the health summary LifeOS
  already stores, spends against a usual day, moments, entries, and tomorrow's first things. Nothing new is asked of the health app.
- `server/src/domain/closeDay.ts` saves the closing in `app_meta` (`day_close:<date>`), so there is no migration.
  Words or a mood also become a journal entry. The nudge setting is `app_meta.evening_nudge`.
- Routes: `GET /v1/day/review`, `POST /v1/day/close`, `GET /v1/day/closings`, `GET|PUT /v1/day/nudge`.
- `app/src/lib/evening.ts` holds the phone's rules. `app/src/lib/day.ts` closes the day (through the outbox when
  offline) and schedules the next 14 nudges one by one, so tonight's can be dropped. Opening the app tops them up.
- A day runs until 4 in the morning, for closing and for journal entries.

## Rules to keep

- The look back shows what happened, never a list of what didn't.
- Mood is weather, never a colour. Empty days are a dot.
- The look back works without Claude. If Claude fails, the review is the day in numbers and says so.
