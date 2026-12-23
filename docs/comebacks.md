# Comebacks

How filed things come back to you, without the phone nagging.

| Kind | Example | How it comes back |
|---|---|---|
| Repeat | "remind me every morning to take the meals out" | One reminder whose time moves to the next one after each Done (or at night if it went by). Done means done for today: a second Done the same day (another screen, the notification, a retry) changes nothing, and Undo puts it back. The item stays active with `completed_at` set, so screens can show "Done for today". Drop stops it. |
| Before an event | "dinner with Aman at 8" | A nudge an hour before, with anything waiting to be brought up with the people in it. |
| Next time I see… | "next time I see Maa, ask about the recipe" | Rides on the next event with that person, comes up in chat when you mention them, and gets one gentle check if a week goes by (Done / Tomorrow / Stop). |
| Someday | an item moved to Someday | Once a day the morning brief asks about one ("still want it?"), each item at most monthly. |

## Ping budget

Pings are a day's phone nudges, planned on the server (`pings` table) and scheduled on the phone as local notifications. Reminders you set at a time always ring and use the budget (4 a day, `app_meta.ping_budget`) first. Magnus's own nudges get what's left; the rest fold into the morning brief. The brief itself isn't counted.

## Morning brief

At most 5 short lines: up to 2 events, up to 2 things due, one folded nudge, how many slipped, and a Someday question if there's room. Then "+N more".

## Night sweep

After 22:00 your time: repeats that went by move on, pings nobody tapped count as missed, comebacks whose item closed are settled, and tomorrow is planned. Acted-on rate (target 60%) is in `GET /v1/comebacks`.

## API

`GET /v1/pings?days=2`, `POST /v1/pings/:id/act {done|later|stop|opened}`, `GET /v1/brief`, `GET /v1/comebacks`, `GET|PUT|DELETE /v1/items/:id/repeat`, `POST /v1/items/:id/bring-up`, `DELETE /v1/comebacks/:id`.
