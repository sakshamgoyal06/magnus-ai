-- What now that learns: every pick shown, what the person did with it, and a weekly plain-words
-- summary of what they tend to take. Nothing here is asked of them; it comes from taps.

create table if not exists whatnow_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  item_id uuid references items (id) on delete set null,
  -- what was offered, kept even if the item goes away
  kind text not null check (kind in ('task', 'joy')),
  item_type text,
  list text,
  pillar text,
  size text check (size in ('short', 'medium', 'long')),
  effort text check (effort in ('low', 'medium', 'high')),
  -- when, and the situation the pick was made for (labels only: never coordinates)
  part_of_day text not null check (part_of_day in ('morning', 'afternoon', 'evening', 'night')),
  weekday smallint not null,
  situation jsonb not null default '{}'::jsonb,
  sit_key text not null,
  explore boolean not null default false,
  why text,
  first_step text,
  -- what happened: do (started it), not_now, done (already done), closed (left without a tap)
  action text check (action in ('do', 'not_now', 'done', 'closed')),
  -- facts the person corrected with a tap: [{key, from, to}]
  flips jsonb not null default '[]'::jsonb,
  -- the Pomodoro after "do": finished (true) or stopped early (false)
  finished boolean,
  shown_at timestamptz not null default now(),
  acted_at timestamptz
);
create index if not exists whatnow_log_recent on whatnow_log (user_id, shown_at desc);
create index if not exists whatnow_log_item on whatnow_log (item_id, acted_at desc);

-- The weekly summary of what What now has learned, in plain words, shown on "What LifeOS knows about me".
create table if not exists whatnow_profile (
  user_id uuid primary key default lifeos_uid() references users (id) on delete cascade,
  summary text[] not null default '{}',
  stats jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['whatnow_log', 'whatnow_profile'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid())', t);
    execute format('grant select, insert, update, delete on %I to lifeos_app', t);
  end loop;
end $$;
