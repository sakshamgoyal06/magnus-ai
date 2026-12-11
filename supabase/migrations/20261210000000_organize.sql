-- Organize your life: your own lists, people, per-person state, three new kinds, how sure Magnus was
-- when it filed something, and the fixes it learns from. LifeOS Supabase project only, never the
-- health app's. Safe to run more than once.

-- ---------- lists: the nine starter lists plus any you name ----------
create table if not exists lists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  -- what items.list holds: 'watch', 'gift-ideas', 'goa-trip'
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name text not null,
  -- one line the router reads to decide what belongs here
  description text,
  template text not null default 'notes' check (template in ('media', 'place', 'shopping', 'checklist', 'notes')),
  icon text,
  pillar text check (pillar in ('health', 'wealth', 'wisdom', 'joy')),
  starter boolean not null default false,
  goal_id uuid references goals (id) on delete set null,
  event_item_id uuid references items (id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists lists_user_slug on lists (user_id, slug);

-- items.list was one of nine names; it now holds any list's slug.
alter table items drop constraint if exists items_list_check;
alter table items drop constraint if exists items_list_slug_check;
alter table items add constraint items_list_slug_check check (list is null or list ~ '^[a-z0-9][a-z0-9-]{0,39}$');

-- ---------- three new kinds ----------
alter table items drop constraint if exists items_type_check;
alter table items add constraint items_type_check check (type in (
  'todo', 'reminder', 'event', 'moment', 'shopping', 'list_item',
  'idea', 'follow_up', 'decision', 'waiting_on',
  'memory', 'principle', 'question'
));

-- ---------- how it was filed ----------
-- 0..1, how sure Magnus was about where this went
alter table items add column if not exists confidence numeric(3, 2);
-- 'code', the model id, or 'you' once you moved or confirmed it
alter table items add column if not exists routed_by text;
-- other places it could have gone: [{"list": "read", "type": "list_item"}]
alter table items add column if not exists alternatives jsonb;
-- Magnus couldn't tell where this goes: it waits in the Unsorted tray
alter table items add column if not exists needs_sort boolean not null default false;
create index if not exists items_needs_sort on items (user_id) where needs_sort and deleted_at is null;

-- Words to search, for Ask and for matching before making something new.
create index if not exists items_search on items using gin (
  to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(original_text, '') || ' ' || coalesce(notes, ''))
);

-- ---------- people ----------
create table if not exists people (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  name text not null,
  -- other names for the same person: 'maa', 'mummy', 'wife'
  aliases text[] not null default '{}',
  relation text,
  birthday date,
  notes text,
  -- what they like, in a few words, for picks made for both of you
  tastes text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists people_user on people (user_id) where deleted_at is null;

-- A thing is with, for, about or owed by a person; a list entry can be seen or wanted by them.
create table if not exists item_people (
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  item_id uuid not null references items (id) on delete cascade,
  person_id uuid not null references people (id) on delete cascade,
  role text not null check (role in ('with', 'for', 'about', 'owed_by', 'seen', 'wants')),
  created_at timestamptz not null default now(),
  primary key (item_id, person_id, role)
);
create index if not exists item_people_person on item_people (person_id, role);

-- ---------- what Magnus learns from your fixes ----------
create table if not exists routing_lessons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  -- the words of the thing that was filed wrong
  words text not null,
  from_type text,
  from_list text,
  to_type text,
  to_list text,
  created_at timestamptz not null default now()
);
create index if not exists routing_lessons_recent on routing_lessons (user_id, created_at desc);

-- Lines from a chat that could go in the journal, offered in the evening shutdown.
alter table captures add column if not exists journal_candidates jsonb;

-- ---------- row-level security, like every other user table ----------
do $$
declare t text;
begin
  foreach t in array array['lists', 'people', 'item_people', 'routing_lessons'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid())', t);
    execute format('grant select, insert, update, delete on %I to lifeos_app', t);
  end loop;
end $$;
