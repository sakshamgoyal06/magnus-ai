-- LifeOS core schema. Applies to the LifeOS Supabase project only, never the health app's.
-- One person uses the app; the server is the only client, so RLS is on with no policies
-- (the anon and authenticated roles see nothing; the server connects as the owner).


-- Every capture as it arrived: text, voice, photo or share. client_id makes retries safe.
create table if not exists captures (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  kind text not null check (kind in ('text', 'voice', 'photo', 'share')),
  text text,
  transcript text,
  language text,
  shared_url text,
  shared_app text,
  status text not null default 'received' check (status in ('received', 'processed', 'failed')),
  reply text,
  -- the action cards shown for this capture, and what Undo has to put back
  result jsonb,
  undone_at timestamptz,
  attempts int not null default 0,
  error text,
  captured_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists goals (
  id uuid primary key default gen_random_uuid(),
  pillar text not null check (pillar in ('health', 'wealth', 'wisdom', 'joy')),
  title text not null,
  why text,
  measure text,
  target numeric,
  current numeric,
  unit text,
  due_date date,
  status text not null default 'waiting' check (status in ('focus', 'waiting', 'done', 'dropped')),
  source text not null default 'app',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One focus per pillar.
create unique index if not exists goals_one_focus_per_pillar on goals (pillar) where status = 'focus';

-- Every item the app keeps: todos, reminders, events, moments, shopping, list items, ideas,
-- follow ups, decisions, waiting on.
create table if not exists items (
  id uuid primary key default gen_random_uuid(),
  capture_id uuid references captures (id) on delete set null,
  type text not null check (type in (
    'todo', 'reminder', 'event', 'moment', 'shopping', 'list_item',
    'idea', 'follow_up', 'decision', 'waiting_on'
  )),
  list text check (list in (
    'watch', 'songs', 'read', 'ideas', 'poetry', 'stories', 'travel', 'food', 'wishlist'
  )),
  title text not null,
  original_text text,
  notes text,
  pillar text check (pillar in ('health', 'wealth', 'wisdom', 'joy')),
  status text not null default 'active' check (status in ('active', 'doing', 'paused', 'done', 'dropped')),
  someday boolean not null default false,
  -- progress for long things: {"current": 120, "total": 340, "unit": "pages"} or {"stage": "chords"}
  progress jsonb,
  pause_reason text check (pause_reason in (
    'no_time', 'waiting_on_someone', 'not_the_season', 'lost_interest', 'blocked', 'mode', 'other'
  )),
  pause_note text,
  -- {"kind": "date", "on": "2027-01-15"} | {"kind": "mode_end", "mode_id": "..."} | {"kind": "person", "who": "Aman"}
  resume_trigger jsonb,
  paused_at timestamptz,
  due_date date,
  remind_at timestamptz,
  event_start timestamptz,
  event_end timestamptz,
  person text,
  place text,
  source text not null default 'text' check (source in ('text', 'voice', 'photo', 'share', 'import', 'app')),
  source_detail text,
  url text,
  cover_url text,
  -- when a Joy item fits: {"minutes": 106, "energy": "low", "where": "home", "with": "wife", "cost": "free", "tags": ["drama"]}
  fit jsonb,
  rating text check (rating in ('loved', 'fine', 'not_for_me')),
  done_note text,
  group_id uuid,
  parent_id uuid references items (id) on delete set null,
  goal_id uuid references goals (id) on delete set null,
  moved_count int not null default 0,
  completed_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists items_open on items (status, type) where deleted_at is null;
create index if not exists items_list on items (list, status) where deleted_at is null;
create index if not exists items_capture on items (capture_id);
create index if not exists items_title_lower on items (lower(title));

-- Priorities for a 3-month season, set in the first-run setup.
create table if not exists seasons (
  id uuid primary key default gen_random_uuid(),
  north_star text,
  pillar_order text[] not null default array['wealth', 'health', 'wisdom', 'joy'],
  non_negotiables jsonb not null default '[]'::jsonb,
  joy_picks text[] not null default array[]::text[],
  day jsonb not null default '{"wake": "06:30", "workStart": "10:00", "workEnd": "19:00", "brief": "07:30", "shutdown": "21:30"}'::jsonb,
  set_on date not null default current_date,
  review_on date not null default (current_date + 91),
  created_at timestamptz not null default now()
);

-- Life modes: minimum viable day, sick, crunch, away, low mood. Each one expires.
create table if not exists modes (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('mvd', 'sick', 'crunch', 'away', 'low_mood')),
  starts_on date not null,
  ends_on date not null,
  place text,
  note text,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index if not exists modes_open on modes (ends_on) where ended_at is null;

-- One row per day: health score, day mode, the plan.
create table if not exists day_log (
  day date primary key,
  health_score int check (health_score between 0 and 100),
  score_source text check (score_source in ('tap', 'health_app')),
  day_mode text check (day_mode in ('push', 'steady', 'recover')),
  plan jsonb,
  approved_at timestamptz,
  shutdown_note text,
  updated_at timestamptz not null default now()
);

-- Pomodoro rounds.
create table if not exists focus_sessions (
  id uuid primary key default gen_random_uuid(),
  client_id text unique,
  item_id uuid references items (id) on delete set null,
  pillar text check (pillar in ('health', 'wealth', 'wisdom', 'joy')),
  kind text not null default 'focus' check (kind in ('focus', 'short_break', 'long_break')),
  started_at timestamptz not null,
  planned_minutes int not null,
  actual_minutes numeric not null default 0,
  completed boolean not null default false,
  created_at timestamptz not null default now()
);

-- Interest profile built from lists, ratings and moments.
create table if not exists interests (
  tag text primary key,
  weight numeric not null default 0,
  updated_at timestamptz not null default now()
);

-- Scheduled jobs run once per day.
create table if not exists job_runs (
  job text not null,
  run_on date not null,
  ran_at timestamptz not null default now(),
  primary key (job, run_on)
);

-- Small key-value state, e.g. when the app was last opened (for "coming back after a break").
create table if not exists app_meta (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table app_meta enable row level security;
alter table captures enable row level security;
alter table goals enable row level security;
alter table items enable row level security;
alter table seasons enable row level security;
alter table modes enable row level security;
alter table day_log enable row level security;
alter table focus_sessions enable row level security;
alter table interests enable row level security;
alter table job_runs enable row level security;
