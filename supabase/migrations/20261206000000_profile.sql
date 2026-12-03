-- What Magnus should know about each person: a short "about me" and, per pillar, where they are
-- now, what matters to them there, and anything else that helps. Written in onboarding, editable
-- in Profile, and read into every chat reply. LifeOS Supabase project only.

create table if not exists profile_notes (
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  topic text not null check (topic in ('about', 'health', 'wealth', 'wisdom', 'joy')),
  now_text text,
  matters text,
  know text,
  updated_at timestamptz not null default now(),
  primary key (user_id, topic)
);

alter table profile_notes enable row level security;
drop policy if exists own_rows on profile_notes;
create policy own_rows on profile_notes to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid());
grant select, insert, update, delete on profile_notes to lifeos_app;
