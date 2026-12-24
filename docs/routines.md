# Routines and the normal week

Goals say where you're going. Routines are what the days are made of: gym, reading, journaling, working hours. They live apart from goals, though one can serve a goal.

## Why

Every habit used to land on 9:00. The New Year journey never asked for a time, and a repeat with no time falls back to 09:00. There was also nowhere to say "I work in the afternoon", so nothing could tell whether a day was too full.

## Two kinds

| Kind | Example | What it does |
|---|---|---|
| Routine | "Read in the evening", "gym 3 times a week" | Rings, shows on Today, Done means done for today |
| Block | "I work 1 to 9 on weekdays" | Time that's taken. Never rings, nothing to tick |

A routine carries a repeating item (see comebacks.md), so older apps still show and ring it. The repeat on that item is the truth about when it happens: change or stop it on the item's own screen and the routine follows. Repeats that existed before become routines the first time the week is read. Goal habits sitting at 9:00 are marked `needs_when`, keep ringing at 9:00, and the app asks for a part of the day once.

## Finding a time

They say a part of the day (morning, afternoon, evening, night, any) or an exact time. Without an exact time the server takes the first free slot in that part, on all of its days, ten minutes clear of anything else. "3 times a week" takes the roomiest days, spread out. A one-off reminder whose time Magnus guessed at 9:00 is moved to a free slot the same way.

Until working hours are given, the season's hours (10:00 to 19:00 by default) stand in on weekdays and are shown as a guess.

## Does it fit

Plain code, no model: `server/src/domain/rhythm.ts`. A day's room is waking hours, minus 2h 30m for meals and getting around, minus blocks, minus each routine and ten minutes to change over. Under an hour left is tight; below zero is too much.

Suggestions, in order, each checked against the ones before it so taking all of them leads to a week that fits:

1. Two things at once: move the less important one.
2. Weekends with more than two hours of non-Joy routines: keep those to weekdays.
3. Too full: the least important thing three times a week, then shorter, then parked. A must is never dropped.
4. Under half done in the last two weeks: fewer days.
5. More than three musts: pick three.

Nothing changes until it's tapped or agreed in chat.

Today is weighed the same way with the phone's calendar and to-dos counted in, from now on. When it's over, Today offers the softest things to let slip: routines are skipped, to-dos move to the roomiest of the next six days. The morning brief gets one line.

## Magnus

`set_routine` makes, changes and stops them; every change is a card with Undo. Each message carries the normal week, the room left per day and the suggestions, so "is this realistic?" is answered with numbers. Describing a day ("gym in the morning, work in the afternoon") is not a task dump and skips the coaching.

## Marking

Writing in the journal ticks a Journal routine. A tick before 4:00 on last night's routine counts for last night. A late routine nobody ticked moves on in the early-morning job. Skipping on purpose isn't a miss.

## API

`GET /v1/rhythm`, `POST /v1/rhythm/today {calendar}`, `POST /v1/rhythm/apply {ids}`, `POST /v1/rhythm/slip {things}`, `PUT /v1/rhythm/day {wake, shutdown}`, `POST /v1/routines`, `PATCH|DELETE /v1/routines/:id`, `POST /v1/routines/:id/log {done|skipped|null}`. Migration: `20261225000000_routines.sql`.
