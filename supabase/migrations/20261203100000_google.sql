-- Google sign-in for LifeOS (one account). Applies to the LifeOS Supabase project only.
-- The refresh token is stored encrypted (AES-256-GCM, key in LIFEOS_TOKEN_KEY on the server).

create table if not exists google_account (
  id int primary key default 1 check (id = 1),
  email text,
  scopes text[] not null default '{}',
  refresh_token_enc text not null,
  access_token_enc text,
  access_expires_at timestamptz,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One-time codes for the sign-in link, valid for 10 minutes.
create table if not exists google_auth_states (
  state text primary key,
  scopes text[] not null,
  created_at timestamptz not null default now()
);

alter table items add column if not exists google_event_id text;
alter table items add column if not exists google_event_link text;

alter table google_account enable row level security;
alter table google_auth_states enable row level security;
