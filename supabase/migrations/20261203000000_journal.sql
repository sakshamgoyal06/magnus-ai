-- LifeOS journal. Applies to the LifeOS Supabase project only, never the health app's.
-- Journal text is private: RLS on with no policies, so only the server (owner) can read it.

-- One entry per voice note or typed note. original_text / transcript keep the person's words
-- exactly; every other field is derived by Magnus and editable.
create table if not exists journal_entries (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  entry_date date not null,
  kind text not null check (kind in ('voice', 'text', 'mood')),
  original_text text,
  transcript text,
  language text,
  status text not null default 'received' check (status in ('received', 'structured', 'failed')),
  mood smallint check (mood between -2 and 2),
  energy smallint check (energy between -2 and 2),
  feelings text[] not null default '{}',
  themes text[] not null default '{}',
  wins text[] not null default '{}',
  struggles text[] not null default '{}',
  gratitude text[] not null default '{}',
  people text[] not null default '{}',
  summary text,
  reply text,
  -- what structuring suggested but did not do (e.g. threads that look solved), and what Undo removes
  structured jsonb,
  model text,
  usage jsonb,
  error text,
  edited_at timestamptz,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists journal_entries_date on journal_entries (entry_date desc, captured_at desc);

-- A recurring problem, worry or hope, named in the person's words.
create table if not exists journal_threads (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  kind text not null default 'problem' check (kind in ('problem', 'worry', 'hope')),
  status text not null default 'open' check (status in ('open', 'easing', 'solved')),
  keywords text[] not null default '{}',
  first_seen date not null,
  last_seen date not null,
  solved_on date,
  solved_entry_id uuid references journal_entries (id) on delete set null,
  merged_into uuid references journal_threads (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists journal_threads_status on journal_threads (status, last_seen desc);

create table if not exists journal_mentions (
  entry_id uuid not null references journal_entries (id) on delete cascade,
  thread_id uuid not null references journal_threads (id) on delete cascade,
  sentiment smallint not null default 0 check (sentiment between -2 and 2),
  quote text,
  created_at timestamptz not null default now(),
  primary key (entry_id, thread_id)
);
create index if not exists journal_mentions_thread on journal_mentions (thread_id);

-- Something Magnus wants to show once, at the right moment.
create table if not exists journal_reflections (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('this_will_pass', 'pattern', 'solved_win', 'welcome_back', 'weekly')),
  text text not null,
  entry_id uuid references journal_entries (id) on delete cascade,
  thread_id uuid references journal_threads (id) on delete cascade,
  show_from timestamptz not null default now(),
  shown_at timestamptz,
  dismissed_at timestamptz,
  reaction text check (reaction in ('helpful', 'not_helpful')),
  created_at timestamptz not null default now()
);
create index if not exists journal_reflections_due on journal_reflections (show_from) where dismissed_at is null;

-- Daily mood, derived, so there is nothing to keep in sync.
create or replace view journal_days with (security_invoker = true) as
  select entry_date as day,
         round(avg(mood)::numeric, 2) as mood,
         round(avg(energy)::numeric, 2) as energy,
         count(*)::int as entries
  from journal_entries
  where status = 'structured' or kind = 'mood'
  group by entry_date;

alter table journal_entries enable row level security;
alter table journal_threads enable row level security;
alter table journal_mentions enable row level security;
alter table journal_reflections enable row level security;

-- The view must not leak through the public API roles either.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on journal_days from anon, authenticated;
  end if;
end $$;
