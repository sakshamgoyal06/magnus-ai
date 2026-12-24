-- Routines: what a normal day is made of, next to goals and to-dos.
--   routine  something they do on some days (gym, reading, journaling). It carries a repeating item, so it
--            rings, shows on Today and is ticked off like any reminder.
--   block    time that's simply taken (work, college, a commute). Never rings, nothing to tick.
-- `at` is the exact time they chose; without it Magnus finds a free time in the part of the day they said,
-- and `time` is what came out. needs_when: it came in with no time at all (it used to land on 9:00).

create table if not exists routines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  title text not null,
  kind text not null default 'routine' check (kind in ('routine', 'block')),
  pillar text check (pillar in ('health', 'wealth', 'wisdom', 'joy')),
  part text not null default 'any' check (part in ('morning', 'afternoon', 'evening', 'night', 'any')),
  at text check (at ~ '^[0-2][0-9]:[0-5][0-9]$'),
  time text not null check (time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  days text[] not null default array['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
  minutes int not null default 30 check (minutes between 1 and 1080),
  priority text not null default 'should' check (priority in ('must', 'should', 'nice')),
  remind boolean not null default true,
  -- journal: ticks itself when they journal; work: their working hours
  link text check (link in ('journal', 'work')),
  goal_id uuid references goals (id) on delete set null,
  item_id uuid references items (id) on delete set null,
  needs_when boolean not null default false,
  status text not null default 'active' check (status in ('active', 'stopped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists routines_active on routines (user_id) where status = 'active';
create unique index if not exists routines_one_per_item on routines (item_id) where status = 'active';

-- One row per routine and day it was done or let slip on purpose. No row on a planned day means it was missed.
create table if not exists routine_log (
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  routine_id uuid not null references routines (id) on delete cascade,
  day date not null,
  state text not null check (state in ('done', 'skipped')),
  created_at timestamptz not null default now(),
  primary key (routine_id, day)
);
create index if not exists routine_log_day on routine_log (user_id, day);

-- A routine with its reminder off still shows on Today at its time; the phone just doesn't ring.
alter table items add column if not exists quiet boolean not null default false;

do $$
declare t text;
begin
  foreach t in array array['routines', 'routine_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid())', t);
    execute format('grant select, insert, update, delete on %I to lifeos_app', t);
  end loop;
end $$;
