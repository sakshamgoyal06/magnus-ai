-- What a goal's daily steps lead to: the numbers its milestones are measured by, what was logged, and finished things.
--   goal_paths.tracks      what is measured: poems finished, rounds run, money saved, weight. [] = nothing, milestones are a yes or no
--   goal_paths.by_workout  a workout in Magnus Health ticks this goal's daily step
--   goal_log               one row per thing logged for a goal. Finished poems and books are items on their list; they are counted, never copied here
-- LifeOS Supabase project only, never the health app's. Safe to run more than once.

-- [{"id": "poems", "kind": "count", "label": "Poems finished", "unit": "poems", "list": "poetry", "from": null, "health": null, "skip": []}]
--   count: done items on that list, best: the highest single log, total: all logs added up, latest: the last log
alter table goal_paths add column if not exists tracks jsonb not null default '[]'::jsonb;
alter table goal_paths add column if not exists by_workout boolean not null default false;

create table if not exists goal_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  goal_id uuid not null references goals (id) on delete cascade,
  -- log: what they did or measured; finish: they finished the item from the goal's page
  kind text not null default 'log' check (kind in ('log', 'finish')),
  track_id text,
  day date not null,
  amount numeric,
  -- their own words, never changed or translated
  note text,
  -- the poem it was a line of, the book it was pages of
  item_id uuid references items (id) on delete set null,
  source text not null default 'you' check (source in ('you', 'chat', 'journal', 'health')),
  -- the same log sent twice counts once
  client_key text,
  -- undone. Kept, so a reading from the health app they removed doesn't come back
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists goal_log_key on goal_log (user_id, client_key);
create index if not exists goal_log_goal on goal_log (user_id, goal_id, day);

alter table goal_log enable row level security;
drop policy if exists own_rows on goal_log;
create policy own_rows on goal_log to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid());
grant select, insert, update, delete on goal_log to lifeos_app;
