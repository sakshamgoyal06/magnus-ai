-- Comebacks: how things come back to the person after they're filed.
--   recurring     "remind me every morning": the item's remind_at moves to the next time after each one
--   before_event  a nudge ahead of an event, carrying anything to bring up with the people in it
--   person        "next time I see Maa, ask about the recipe": shows before anything with that person,
--                 in chat when they come up, and as a gentle check if a week goes by
--   someday       a once-a-month "still want this?" on a Someday item, in the morning brief
-- Pings are the planned phone nudges for a day, under a budget (4 a day by default). The phone
-- schedules them as local notifications; at the end of the day the nightly sweep settles them.

create table if not exists comebacks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  item_id uuid references items (id) on delete cascade,
  person_id uuid references people (id) on delete cascade,
  kind text not null check (kind in ('recurring', 'before_event', 'person', 'someday')),
  -- recurring: {every: day|weekday|weekend|week|month, on: [mon..sun], day_of_month, time: "HH:MM"}
  -- before_event: {minutes: 60}; person: {}; someday: {}
  rule jsonb not null default '{}'::jsonb,
  status text not null default 'active' check (status in ('active', 'stopped', 'done')),
  next_at timestamptz,
  last_fired_at timestamptz,
  fired_count int not null default 0,
  acted_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists comebacks_open on comebacks (user_id, kind) where status = 'active';
create index if not exists comebacks_item on comebacks (item_id);
create unique index if not exists comebacks_one_recurring on comebacks (item_id) where kind = 'recurring' and status = 'active';
create unique index if not exists comebacks_one_someday on comebacks (item_id) where kind = 'someday';

create table if not exists pings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  comeback_id uuid references comebacks (id) on delete cascade,
  item_id uuid references items (id) on delete cascade,
  day date not null,
  at timestamptz not null,
  kind text not null check (kind in ('brief', 'before_event', 'person', 'someday', 'overdue')),
  -- the same thing on the same day keeps one row, so re-planning never doubles a nudge
  key text not null,
  title text not null,
  body text,
  url text,
  -- planned: will ping; folded: over budget, shown in the brief instead; done / later / stopped:
  -- what they tapped; missed: pinged and nothing tapped by the night sweep
  state text not null default 'planned' check (state in ('planned', 'folded', 'done', 'later', 'stopped', 'opened', 'missed')),
  acted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, day, key)
);
create index if not exists pings_day on pings (user_id, day);

do $$
declare t text;
begin
  foreach t in array array['comebacks', 'pings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid())', t);
    execute format('grant select, insert, update, delete on %I to lifeos_app', t);
  end loop;
end $$;
