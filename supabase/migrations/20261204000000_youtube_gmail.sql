-- YouTube playlists, Gmail drafts and spends from bank emails. LifeOS Supabase project only.

-- Ids LifeOS keeps in the Google account: the LifeOS calendar, the two playlists, the Gmail cursor.
create table if not exists google_resources (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

alter table items add column if not exists youtube_video_id text;
alter table items add column if not exists youtube_playlist_item_id text;
alter table items add column if not exists gmail_draft_id text;
alter table items add column if not exists gmail_draft_link text;

-- One row per money movement read from a bank or card alert email (or added by hand).
-- original_text keeps the email's own words (subject + first lines), never rewritten.
create table if not exists spends (
  id uuid primary key default gen_random_uuid(),
  gmail_id text unique,
  source text not null default 'gmail' check (source in ('gmail', 'manual')),
  direction text not null default 'debit' check (direction in ('debit', 'credit')),
  amount numeric(14, 2) not null check (amount >= 0),
  currency text not null default 'INR',
  merchant text,
  category text not null default 'other',
  account text,
  bank text,
  spent_at timestamptz not null,
  original_text text,
  parsed_by text not null default 'code',
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists spends_when on spends (spent_at desc) where deleted_at is null;

alter table google_resources enable row level security;
alter table spends enable row level security;
