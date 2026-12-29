-- A goal's path: the goal broken into milestones, the milestone they're on broken into small steps, and the
-- promise they locked in (which days, the small version for a bad day, what they'll do when it gets hard).
--   goal_paths  one row per goal that has been locked in
--   path_log    one row per step (or small version) actually done; progress is counted from here, never stored
-- LifeOS Supabase project only, never the health app's. Safe to run more than once.

create table if not exists goal_paths (
  goal_id uuid primary key references goals (id) on delete cascade,
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  status text not null default 'locked' check (status in ('locked', 'done', 'stopped')),
  -- [{"id": "m1", "title": "...", "proof": "...", "due": "2027-02-14", "sessions": 18, "reached_on": null,
  --   "steps": [{"id": "s1", "title": "...", "minutes": 25, "times": 1}]}]  steps only for the one they're on
  milestones jsonb not null default '[]'::jsonb,
  -- the daily step rings and is ticked through this routine (and its repeating item)
  routine_id uuid references routines (id) on delete set null,
  days text[] not null,
  small text,
  -- {"if": "I get home late", "then": "do the small one before dinner"}
  obstacle jsonb,
  -- who they told, by name
  witness text,
  -- what today's tick will count for: {"stepId": "s1", "small": false}
  offer jsonb,
  -- every change to the plan after locking: [{"on": "2027-01-20", "kind": "later", "reason": "...", "line": "..."}]
  changes jsonb not null default '[]'::jsonb,
  -- "Keep the plan": don't ask again for a week
  asked_on date,
  lock_key text,
  locked_on date not null,
  finished_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists goal_paths_locked on goal_paths (user_id) where status = 'locked';
create unique index if not exists goal_paths_lock_key on goal_paths (user_id, lock_key);

create table if not exists path_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  goal_id uuid not null references goals (id) on delete cascade,
  step_id text not null,
  day date not null,
  kind text not null check (kind in ('step', 'small')),
  -- tick: the day's own step, one a day; extra: a second one the same day, or one on a day off
  source text not null default 'tick' check (source in ('tick', 'extra')),
  title text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists path_log_one_tick on path_log (goal_id, day) where source = 'tick';
create index if not exists path_log_goal on path_log (user_id, goal_id, day);

do $$
declare t text;
begin
  foreach t in array array['goal_paths', 'path_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid())', t);
    execute format('grant select, insert, update, delete on %I to lifeos_app', t);
  end loop;
end $$;
