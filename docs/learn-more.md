# Telling Magnus more

"When I go to Jaipur in February, remind me to look for blue pottery for Dad" is a reminder, and it also says two
things and hints at a third:

| In the message | Kind | What happens |
| --- | --- | --- |
| A trip to Jaipur, in February | said | kept at once (`trips`) |
| Dad | said | added to People at once |
| Dad likes blue pottery | a guess | asked, yes or no. Saved to Dad only on yes |

Under the reply comes one card, "Tell me a bit more", with at most one row for each. Every row can be ignored.

Rules:
- A guess is never saved, and never used, until yes. Yes can be undone.
- Each thing is asked once. At most one guess and one person per message.
- Nothing is asked at bedtime or on the first turn of a brain dump.
- Undo on the message takes back the trip and the person too.

**Trips.** Days, who's going and plans are all optional, on `trip-plan/[id]` or by telling Magnus. Magnus sees coming
trips with every message. Something to do there hangs on the trip (`items.trip_id`) and comes back at 10:00 on the first
day once the days are known. Once a trip has begun and both days are known, it shows among the journal's trip pages.

**People.** A photo, who they are, birthday (year optional, kept as 1904 when unknown), likes one by one, notes and the
trips they're on. Photos are in the private `board` bucket under `<user>/people/`, with links that run out, and are deleted when
the photo is replaced or removed, or the account is deleted.

**Switches.** The app says it can show this with the `learn` feature; older apps get neither trips nor questions.
Until `supabase/migrations/20261230000000_learn.sql` is run, the server leaves all of it off (`learnReady`).

Code: `server/src/domain/{trips,learn,peoplePhotos}.ts`, `server/src/routes/learn.ts`, `app/src/lib/learn.ts`,
`app/src/components/LearnCard.tsx`, `app/src/app/trip-plan/[id].tsx`, `app/src/app/person/[id].tsx`.
