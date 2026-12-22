-- Places: real points on the map behind the things you do.
--   pin     "this is where I parked": where the phone was when they said it
--   place   a shop, restaurant or service center picked from a map search
--   phone   a place reminder named on the phone before places lived on the server
-- Raw location and any trail stay on the phone. Only places the person names or picks are kept here.
-- Items point at a place with place_id; the old free-text items.place stays as the words they used.

create table if not exists places (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  kind text not null default 'place' check (kind in ('pin', 'place', 'home', 'work')),
  source text not null default 'search' check (source in ('pin', 'search', 'map', 'phone', 'manual')),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  address text,
  google_place_id text,
  maps_url text,
  -- place reminders: how close counts as "arrived", in metres
  radius int not null default 150 check (radius between 50 and 2000),
  note text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists places_live on places (user_id, updated_at desc) where deleted_at is null;
create unique index if not exists places_one_google on places (user_id, google_place_id) where google_place_id is not null and deleted_at is null;

alter table items add column if not exists place_id uuid references places (id) on delete set null;
create index if not exists items_place on items (place_id) where place_id is not null;

alter table places enable row level security;
drop policy if exists own_rows on places;
create policy own_rows on places to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid());
grant select, insert, update, delete on places to lifeos_app;
