-- The health app (Magnus Health) link: LifeOS keeps its own copy of the 7-day summary the health app
-- serves at GET /api/health/lifeos/summary (read-only token). LifeOS never reads the health database.
create table if not exists health_summaries (
  user_id uuid primary key default lifeos_uid() references users (id) on delete cascade,
  summary jsonb,
  fetched_at timestamptz,
  -- the last failed fetch, cleared on the next good one
  error text,
  error_at timestamptz,
  updated_at timestamptz not null default now()
);

do $$
begin
  execute 'alter table health_summaries enable row level security';
  execute 'drop policy if exists own_rows on health_summaries';
  execute 'create policy own_rows on health_summaries to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid())';
  execute 'grant select, insert, update, delete on health_summaries to lifeos_app';
end $$;
