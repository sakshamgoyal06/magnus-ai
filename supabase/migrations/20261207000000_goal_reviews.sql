-- Goal checks: every few days Magnus reads goals, profile, schedule, tasks, journal, moments and
-- chat, and says what isn't lining up with the goals, plus next steps for goals that have none.
-- LifeOS Supabase project only.

create table if not exists goal_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  run_on date not null,
  -- the plain message shown in Chat and on Today
  text text not null,
  -- {"headline": "...", "misaligned": [...], "next_steps": [...], "on_track": [...]}
  review jsonb not null,
  -- what Magnus saw, by count, so a review can be explained later (no personal text)
  signals jsonb,
  model text,
  -- the app has shown it in Chat (and notified)
  seen_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists goal_reviews_user_recent on goal_reviews (user_id, created_at desc);

alter table goal_reviews enable row level security;
drop policy if exists own_rows on goal_reviews;
create policy own_rows on goal_reviews to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid());
grant select, insert, update, delete on goal_reviews to lifeos_app;

-- The review also shows as the one reflection card on Today, labelled "Goal check".
alter table journal_reflections drop constraint if exists journal_reflections_kind_check;
alter table journal_reflections add constraint journal_reflections_kind_check
  check (kind in ('this_will_pass', 'pattern', 'solved_win', 'welcome_back', 'weekly', 'goal_check'));
