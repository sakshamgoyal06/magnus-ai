# Places and maps

Magnus can pin a spot by being told ("this is where I parked"), look places up for a to-do ("which service
center?"), and lay today's errands out as a route that opens in Google Maps.

## What lives where

- **Server (`places` table):** only places the person names or picks: pins, picks from a map search, places named
  while standing there (Places → Name where you are), and older phone-only place reminders (imported once).
  Items point at one with `items.place_id`; `items.place` keeps their own words.
- **Phone:** a copy of the places list (for place reminders and the map offline), learned home/work for What now
  (never sent), and the last known position, sent with each chat message as `here`. The server uses `here` only
  to save a pin and to search near them; it is never stored otherwise.

## Magnus

Apps that send `x-lifeos-features: places` get two more tools and a Places block in the prompt (saved places,
nearest first):

- `pin_place {name, note, for_item}`: saves `here` under the name. A pin with the same name moves (today's
  parking replaces yesterday's). Without `here` the card asks for a tap on **Pin where I am**. Card `place`, with Undo.
- `find_place {query, near, for_item}`: offered only when `GOOGLE_MAPS_SERVER_KEY` is set. The server runs the
  search after Magnus answers (at most two per message, outside the transaction) and returns card
  `place_choices` with up to 3 matches. Nothing is saved until one is tapped (`POST /v1/places` with `itemId`).
- `save_item.place_id`: points a new item at a saved place ("atta from DMart"). Unknown ids are ignored.

Older apps get neither the tools nor the cards.

## API (`/v1`)

| Route | What |
|---|---|
| `GET /places` | Saved places and whether search is set up |
| `POST /places` | Save a place (pin, pick, map, manual); `itemId` links an item too |
| `POST /places/import` | Phone-only place reminders, sent once |
| `PATCH /places/:id`, `DELETE /places/:id`, `POST /places/:id/restore` | Rename, radius, note; remove and undo |
| `GET /places/search?q&lat&lng` | Map picker search (Google Places Text Search) |
| `POST /items/:id/place` | Point an item at a place, or at none |
| `POST /places/route` | Today's route: items with places due/slipped/timed today plus phone calendar events with an address |

## Route

Fixed-time stops (events, timed reminders, calendar events) keep their time order; every other stop is inserted
where it adds the least straight-line distance from where they are (`orderStops`). One Routes API call then
gives real travel times and the line for the map. Without a map key the times are straight-line guesses and say
so. **Navigate** opens `google.com/maps/dir` with up to 10 stops (free, no API call).

## Cost and limits

Google Maps Platform, India prices (Dec 2026): 35,000 Text Search Pro and 70,000 Compute Routes calls a month
free. The field masks ask for Pro fields only (no ratings or opening hours, which bill at the Enterprise rate).
Per person per day: 80 map searches and 40 routes (`LIMITS` in `domain/usage.ts`), logged in `ai_usage` as
`place_search` and `route`.

## Keys

- `GOOGLE_MAPS_SERVER_KEY` (Railway): Places API (New) + Routes API, restricted to those two APIs.
- `GOOGLE_MAPS_ANDROID_KEY` (GitHub secret, read by `app/app.config.js` at prebuild): Maps SDK for Android,
  restricted to package `app.lifeos.magnus` and the signing key's SHA-1. Builds without it show a note where the
  map would be; search, pins and routes still work as lists.
