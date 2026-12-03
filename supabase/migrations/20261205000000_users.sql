-- LifeOS for many people: users, sessions, invites, and a user_id on every row.
-- Applies to the LifeOS Supabase project only, never the health app's.
--
-- Isolation has two locks. The server filters by the signed-in user, and every user table has a
-- row-level security policy for the role `lifeos_app`. For each request the server runs
--   select set_config('role', 'lifeos_app', true), set_config('app.user_id', '<uuid>', true)
-- inside one transaction, so Postgres itself returns only that user's rows and stamps new rows
-- with that user. System tables (users, sessions, invites, sign-in codes) are not granted to
-- lifeos_app at all; only the server's own owner connection reads them.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'lifeos_app') then
    create role lifeos_app nologin;
  end if;
end $$;
grant lifeos_app to current_user;
grant usage on schema public to lifeos_app;

create or replace function lifeos_uid() returns uuid language sql stable as
$$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
grant execute on function lifeos_uid() to lifeos_app;

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  google_sub text unique,
  email text,
  name text,
  picture text,
  time_zone text not null default 'Asia/Kolkata',
  role text not null default 'user' check (role in ('user', 'admin')),
  status text not null default 'active' check (status in ('active', 'disabled')),
  is_owner boolean not null default false,
  onboarded boolean not null default false,
  invite_code text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);
create unique index if not exists users_one_owner on users (is_owner) where is_owner;
create unique index if not exists users_email on users (lower(email)) where email is not null;

-- The person who used LifeOS before accounts existed. Their Google sign-in claims this row
-- (matched on LIFEOS_OWNER_EMAIL), so every existing row stays theirs.
insert into users (id, role, is_owner, onboarded)
values ('00000000-0000-4000-8000-000000000001', 'admin', true, true)
on conflict (id) do nothing;

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  token_hash text not null unique,
  device text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '90 days'
);
create index if not exists sessions_user on sessions (user_id);

create table if not exists invites (
  code text primary key,
  note text,
  uses_left int not null default 1 check (uses_left >= 0),
  created_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now()
);

-- One-time codes the app swaps for a session after Google sends the browser back.
create table if not exists auth_codes (
  code_hash text primary key,
  user_id uuid not null references users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Sign-in states now say who they are for (null while signing in) and where to send the app back.
alter table google_auth_states add column if not exists user_id uuid references users (id) on delete cascade;
alter table google_auth_states add column if not exists purpose text not null default 'connect';
alter table google_auth_states add column if not exists app_redirect text;
alter table google_auth_states add column if not exists invite text;

-- What each person's Claude calls cost, for limits and the admin page.
create table if not exists ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  day date not null,
  kind text not null,
  model text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_usd numeric(12, 6) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_user_day on ai_usage (user_id, day);
create index if not exists ai_usage_day on ai_usage (day);

-- ---------- user_id on every user table ----------
do $$
declare
  t text;
  owner_id uuid := '00000000-0000-4000-8000-000000000001';
begin
  foreach t in array array[
    'captures', 'goals', 'items', 'seasons', 'modes', 'day_log', 'focus_sessions', 'interests', 'job_runs', 'app_meta',
    'journal_entries', 'journal_threads', 'journal_mentions', 'journal_reflections',
    'google_account', 'google_resources', 'spends', 'spend_rules'
  ] loop
    execute format('alter table %I add column if not exists user_id uuid', t);
    execute format('update %I set user_id = %L where user_id is null', t, owner_id);
    execute format('alter table %I alter column user_id set default lifeos_uid()', t);
    execute format('alter table %I alter column user_id set not null', t);
    if not exists (select 1 from pg_constraint where conname = t || '_user_fk') then
      execute format('alter table %I add constraint %I foreign key (user_id) references users (id) on delete cascade', t, t || '_user_fk');
    end if;
    execute format('create index if not exists %I on %I (user_id)', t || '_user_idx', t);
  end loop;
end $$;

-- Keys that were global become per user.
alter table captures drop constraint if exists captures_client_id_key;
create unique index if not exists captures_user_client on captures (user_id, client_id);
alter table focus_sessions drop constraint if exists focus_sessions_client_id_key;
create unique index if not exists focus_sessions_user_client on focus_sessions (user_id, client_id);
alter table journal_entries drop constraint if exists journal_entries_client_id_key;
create unique index if not exists journal_entries_user_client on journal_entries (user_id, client_id);
alter table spends drop constraint if exists spends_gmail_id_key;
create unique index if not exists spends_user_gmail on spends (user_id, gmail_id);
drop index if exists goals_one_focus_per_pillar;
create unique index if not exists goals_one_focus_per_pillar on goals (user_id, pillar) where status = 'focus';

alter table day_log drop constraint if exists day_log_pkey;
alter table day_log add primary key (user_id, day);
alter table interests drop constraint if exists interests_pkey;
alter table interests add primary key (user_id, tag);
alter table job_runs drop constraint if exists job_runs_pkey;
alter table job_runs add primary key (user_id, job, run_on);
alter table app_meta drop constraint if exists app_meta_pkey;
alter table app_meta add primary key (user_id, key);
alter table google_resources drop constraint if exists google_resources_pkey;
alter table google_resources add primary key (user_id, key);
alter table spend_rules drop constraint if exists spend_rules_pkey;
alter table spend_rules add primary key (user_id, merchant_key);
alter table google_account drop constraint if exists google_account_pkey;
alter table google_account drop constraint if exists google_account_id_check;
alter table google_account drop column if exists id;
alter table google_account add primary key (user_id);

-- ---------- row-level security for lifeos_app ----------
do $$
declare t text;
begin
  foreach t in array array[
    'captures', 'goals', 'items', 'seasons', 'modes', 'day_log', 'focus_sessions', 'interests', 'job_runs', 'app_meta',
    'journal_entries', 'journal_threads', 'journal_mentions', 'journal_reflections',
    'google_account', 'google_resources', 'spends', 'spend_rules', 'ai_usage'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid())', t);
    execute format('grant select, insert, update, delete on %I to lifeos_app', t);
  end loop;
end $$;

-- A person can read and edit their own users row (name, time zone, onboarding), nothing else.
alter table users enable row level security;
drop policy if exists own_user on users;
create policy own_user on users to lifeos_app using (id = lifeos_uid()) with check (id = lifeos_uid());
grant select, update (name, time_zone, onboarded, last_seen_at) on users to lifeos_app;

grant select on journal_days to lifeos_app;

alter table sessions enable row level security;
alter table invites enable row level security;
alter table auth_codes enable row level security;
