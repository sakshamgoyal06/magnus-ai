-- Learning from what they say: trips they mention, and a photo for each person.
--   trips         somewhere they're going. Days can be missing at first ("Jaipur in February"): then month holds
--                 "2027-02", or nothing at all. The app asks for the rest once.
--   items.trip_id what belongs to a trip, so it moves when the days are known
--   people.photo  storage path in the private "board" bucket; the app only gets short-lived signed links
-- LifeOS Supabase project only, never the health app's. Safe to run more than once.

alter table people add column if not exists photo text;

create table if not exists trips (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  place text not null check (length(place) between 1 and 80),
  starts_on date,
  ends_on date,
  month text check (month ~ '^\d{4}-\d{2}$'),
  -- who's going: ids from people
  people uuid[] not null default '{}',
  -- what they said about it: plans, where they stay, what they want from it
  note text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on is null or (starts_on is not null and ends_on >= starts_on))
);
create index if not exists trips_live on trips (user_id, starts_on) where deleted_at is null;

alter table items add column if not exists trip_id uuid references trips (id) on delete set null;
create index if not exists items_trip on items (trip_id) where trip_id is not null;

alter table trips enable row level security;
drop policy if exists own_rows on trips;
create policy own_rows on trips to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid());
grant select, insert, update, delete on trips to lifeos_app;
