-- Photos kept with an item (moments first): storage paths in the private "board" bucket, oldest first.
-- The app only ever gets short-lived signed links. LifeOS Supabase project only, never the health app's.
-- Safe to run more than once.
alter table items add column if not exists photos text[] not null default '{}';
