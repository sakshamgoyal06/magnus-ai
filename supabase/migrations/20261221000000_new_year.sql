-- The New Year journey: close out the year, then set up next year's goals so they hold up.
--   year_reviews  one row per person per plan year: the look back, the word for the year, the letter
--                 to open next December, and whether they finished, snoozed or skipped the journey
--   goals         gain the parts that make a goal stick: the year, quarter milestones, the steady
--                 action (a repeating item), the minimum for bad days, and an if-then fail-safe
-- LifeOS Supabase project only, never the health app's. Safe to run more than once.

alter table goals add column if not exists year int;
-- ["Q1 milestone", "Q2 ...", "Q3 ...", "Q4 ..."]
alter table goals add column if not exists milestones jsonb not null default '[]'::jsonb;
-- {"action": "Run 3 km", "every": "week", "on": ["mon","wed","fri"], "time": "07:00", "item_id": "..."}
alter table goals add column if not exists habit jsonb;
-- the smallest version that still counts, for bad days: "Put on running shoes and walk 5 min"
alter table goals add column if not exists minimum text;
-- {"if": "I miss two days in a row", "then": "do the minimum the next morning before phone"}
alter table goals add column if not exists fail_safe jsonb;
-- the goal this one grew out of ("Level up")
alter table goals add column if not exists built_on uuid references goals (id) on delete set null;

create table if not exists year_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  -- the year being planned (2027); the look back is about the year before it
  year int not null,
  status text not null default 'started' check (status in ('started', 'done', 'skipped')),
  -- "Later": don't pop up again before this day
  snoozed_until date,
  word text,
  north_star text,
  -- {"rating": 7, "wins": [...], "lessons": [...], "leave": [...], "proud": "..."}
  look_back jsonb not null default '{}'::jsonb,
  letter text,
  letter_open_on date,
  -- the year in numbers as shown, kept so next year's journey can compare
  stats jsonb not null default '{}'::jsonb,
  -- the app's id for the finish, so a retried Save doesn't make goals twice; and what it made
  finish_key text,
  result jsonb,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists year_reviews_one on year_reviews (user_id, year);

alter table year_reviews enable row level security;
drop policy if exists own_rows on year_reviews;
create policy own_rows on year_reviews to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid());
grant select, insert, update, delete on year_reviews to lifeos_app;
