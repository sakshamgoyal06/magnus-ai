-- The Board (vision board): a picture on a goal, with what could get in the way and an if-then plan.
-- One card a day comes back on Today; a finished goal's card moves to Came true.
-- Its own table, so no existing screen, list, search, What now? or older app ever sees a card.
-- LifeOS Supabase project only, never the health app's. Safe to run more than once.

create table if not exists board_cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  -- the app's id for this add, so a retried upload doesn't make a second card
  client_id text not null,
  -- null = a dream: no goal yet (or its goal was dropped)
  goal_id uuid references goals (id) on delete set null,
  pillar text not null check (pillar in ('health', 'wealth', 'wisdom', 'joy')),
  -- the goal's title when added, or the dream's name, in the person's own words
  title text not null,
  -- a dream that used to be a goal: that goal's title
  was_goal text,
  -- key of the picture in the private "board" storage bucket
  image_path text,
  -- {"obstacle": "...", "plan": "...", "obstacleWords": "...", "planWords": "..."}: the *Words are what they typed or said
  woop jsonb not null default '{}'::jsonb,
  state text not null default 'board' check (state in ('board', 'later', 'came_true', 'let_go')),
  came_true_kind text check (came_true_kind in ('came_true', 'close_enough')),
  came_true_at timestamptz,
  -- Today card rotation
  last_shown_on date,
  shown_count int not null default 0,
  -- tapped Did a step or Not today on this day: off Today until tomorrow
  answered_on date,
  skips_in_row int not null default 0,
  hidden_until date,
  last_tap_at timestamptz,
  last_step text,
  last_step_on date,
  -- the goal's date passed and we asked what now (once)
  overdue_asked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists board_cards_client on board_cards (user_id, client_id);
create index if not exists board_cards_user_state on board_cards (user_id, state, pillar);
create index if not exists board_cards_goal on board_cards (goal_id) where goal_id is not null;

alter table board_cards enable row level security;
drop policy if exists own_rows on board_cards;
create policy own_rows on board_cards to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid());
grant select, insert, update, delete on board_cards to lifeos_app;

-- The private bucket for board pictures. Only the server (service key) reads and writes it; the app
-- gets short-lived signed links. Skipped where there is no Supabase Storage (local test databases).
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('board', 'board', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
    on conflict (id) do update set public = false;
  end if;
end $$;
