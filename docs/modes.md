# Modes: vacation, sick and other days that aren't ordinary

Saksham, 27 Dec 2026: "we should be able to add a vacation mode, sick mode etc". Modes had existed since the first
version, behind a button called "Rough day?", and nothing built after them (routines, pings, goal checks, the evening
nudge) knew about them.

## What each one does

| | Vacation (`away`) | Sick | Low mood | Crunch | Minimum viable day |
|---|---|---|---|---|---|
| Routines | pause | pause | stay | Wisdom, Joy pause | stay |
| To-dos | shopping, and Health, Wealth, Wisdom ones without a real date in those days | Health and Wisdom; work without a real date in those days | dated after it | Wisdom, Joy without a date in it; ideas | stay, Today shows 3 |
| Work hours | not taken | not taken | taken | taken | taken |
| What slipped, person checks, Someday question | wait | wait | wait | as usual | wait |
| Goal check | none | none | none | as usual, told about it | as usual, told about it |
| Evening nudge | rings, asks for one good thing | silent | as usual | as usual | as usual |
| Sunday sweep reminder | off | off | off | as usual | as usual |
| Most days | 60 | 14 | 7 | 14 | 1 |

Never paused by any mode: medicines, doctors, bills and travel papers (by their words, `NEVER_HELD`), the journal,
monthly repeats, anything with a time they set, and reminders they asked for. A due date Magnus guessed isn't a real date.

On the Modes screen the person sees both sides, what pauses and what still comes up, and can move anything across
before starting. Their choice beats the rules.

## Dates

A mode can start later ("Goa from Friday to Tuesday"). It begins on its day, by the morning job or when the app opens,
whichever is first. New dates for the same trip replace the old ones. Falling sick today doesn't cancel Friday's trip;
the later start takes over on its day. One mode at a time.

## Coming back

- Routines go to their next time. The days a mode covered are "off" in the strip, never "missed".
- To-dos it paused that fell due meanwhile spread over the next days, three a day. What had slipped before it is untouched.
- Three days without opening the app normally moves overdue to-dos to Someday. Not when a mode covered the gap.
- Goal checks start again after a few ordinary days, so the first one isn't about the vacation.

## Magnus

`set_mode` starts, plans, changes and (`off`: "I'm back", "feeling better") ends a mode, each a card with Undo. Undo of
a replacement puts the earlier mode back. While one is on, every message carries how to behave (`MODE_RULES[kind].guide`).

## How it works

`server/src/domain/modes.ts`. No migration: whether a mode has begun, and what the person moved across, is in
`app_meta` under `mode:<id>`. `rollModes` ends and begins modes in one read when there is nothing to do.
`GET /v1/modes/active`, `GET /v1/modes/preview?kind&startsOn&endsOn`, `POST /v1/modes {kind, startsOn, endsOn, place, keep, hold}`,
`POST /v1/modes/:id/end` (also cancels a planned one).

The phone rings reminders by itself, so a routine early on the first morning can still ring if the phone hasn't
reached the server since midnight. The hourly background task and opening the app both fix it.
