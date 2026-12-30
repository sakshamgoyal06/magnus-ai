# Journal and closing the day

Saksham, 23 Dec 2026: the journal went unseen, an entry got no real answer, nothing nudged them to write, and
"Close the day" only cleared the to-do list.

## What it does

- **Journal is a tab**: Today · Chat · Journal · Lists. Its page is today's journal and what's in it so far, Your week as one row,
  and the last 7 days' mood. Every day before today is in Previous days, closed until it's tapped (Saksham, 30 Dec),
  with Weeks and trips and All moments under it.
- **Every entry gets an answer**: two to four sentences on the day as they told it, using what LifeOS knows
  about that day. If Claude can't be reached the words are kept, and an hourly job reads them later.
- **Close the day** (`/close-day`) has four steps: look back, what's still open, how it was, Magnus's review.
  Always dark. The second step is left out when nothing is open, and every step can be skipped.
- **One evening nudge**, 10 pm by default, changed in Settings or on the last page. It skips a day already closed.
- Today has a journal card all day, and Close the day at the top from two hours before the nudge.

- **One complete journal** (Saksham, 29 Dec: "All 3 combine in a complete journal. Along with image addition option").
  `components/CompleteJournal.tsx` is one panel: the mood, then three parts, each typed or said, each optional.
  - *Tell about your day* becomes the entry and Magnus answers it. Photos added here belong to the day (a photo-only
    moment of that day) and show right under the entry, so the same memory isn't told again as a moment to add a picture.
  - *Add a moment* is one small thing, saved as it is with no model: a line, up to 10 photos or both, and a pillar if you
    like. "Keep it and add another" saves it and clears the box. This is the only place in the app to add a moment;
    Magnus still keeps one when asked in Chat.
  - *Empty your mind* goes to Magnus to file, whole and with no questions back (`coach: "bed"`), so to-dos stay out of
    the journal. "Off your mind" shows where each thing went.
- The same panel is the top of the Journal tab (with Save) and the third step of Close the day (with energy, and Close
  the day saves it all). Both write into one draft on the phone (`day.draft`), so half-written words are in both. Words
  never saved move to the next day's draft; the mood doesn't.
- Saving sends photos and moments before the entry, so Magnus's answer can know about them. The phone picks a moment's
  id (`POST /v1/moments`) and photos follow it (outbox op `itemPhoto`), so all of it works offline.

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
- A tick in Close the day counts for the day being closed (`day` on `POST /v1/items/:id/status`), whatever the clock says.
  "What's still open" lists that day's things (`open` in `/v1/day/review`), never what is due today, and today's reminder
  stays where it is (Saksham, 31 Dec: closing the 30th in the morning ticked the 31st).
- Mood is weather, never a colour. Empty days are a dot.
- The look back works without Claude. If Claude fails, the review is the day in numbers and says so.
