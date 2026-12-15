# The Board

A picture on a goal, with what could get in the way and an if-then plan (WOOP: wish, outcome, obstacle, plan).
Research behind it: pictures of the dream alone lower effort; pictures joined to the obstacle and a concrete
plan help a little, and the plan does most of the work.

## Data

`board_cards` (migration `20261215000000_board.sql`), its own table rather than an `items` type, so no existing
screen, list, search, What now?, goal check or older app ever sees a card. Pictures go to the private Supabase
Storage bucket `board`; the server signs 6-hour links and the app caches by storage path.

- `goal_id` null = a dream. A dropped goal's card becomes a dream that remembers the goal (`was_goal`).
- `woop` = `{obstacle, plan, obstacleWords, planWords}`. `*Words` are what the person typed, kept as written.
- `state`: `board` (at most 3 per pillar), `later`, `came_true` (`came_true_kind` came_true | close_enough), `let_go`.

## Server (`/v1/board`, all new routes)

| Route | What |
| --- | --- |
| `GET /board` | cards, later, cameTrue, letGo, perPillar, photosReady |
| `GET /board/today` | one card a day (null in minimum viable day mode or once answered) |
| `POST /board/cards` | multipart: `image`, `clientId`, `goalId` or `pillar`+`title`, `woop` (JSON), `placement`, `swapOutId`. 409 `{full, cards}` when the pillar has 3 |
| `PATCH /board/cards/:id` | title, goalId, pillar, woop, state board/later |
| `POST /board/cards/:id/picture` | replace the picture (old one removed) |
| `DELETE /board/cards/:id` | removes the picture from storage too |
| `POST /board/cards/:id/came-true`, `/undo-came-true` | Came true / Close enough, and undo |
| `POST /board/cards/:id/today` | `did` (optional step) or `not_today` |
| `POST /board/cards/:id/overdue` | `push` (new date), `change_plan`, `let_go` (drops the goal with a decision note), `not_now`. Asked once |
| `POST /board/suggest` | 3 tap options from Haiku; the built-in three when it can't. The app also stops waiting after 4 s |

Today rotation: same card all day; next day least recently shown first, focus goals first. Two Not todays in a
row rests a card a week. A card shown 3+ times with no tap in 3 weeks comes up at most weekly.

Server variables: `LIFEOS_SUPABASE_URL`, `LIFEOS_SUPABASE_SERVICE_KEY` (the LifeOS project, never the health app's).
Without them the Board works but cards have no pictures and adding a picture answers 503.

## Left out on purpose

Affirmations, AI-generated pictures, a collage editor, streaks and pushes, wallpaper. Later: picture on the Today
widget, adding from the share sheet, if-then plans as comebacks, the season-review pass, a shared board.
