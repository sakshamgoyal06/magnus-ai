-- Repair jsonb values the server saved twice-encoded. postgres.js stringified the JSON text the code
-- passed, so values like {"day":"2026-12-11"} were stored as the JSON *string* "{\"day\":...}".
-- The server fix (db.ts serializeJson) stops new ones; this turns the old ones back into objects/arrays.
-- Only strings whose text is a JSON object or array are touched. Safe to run more than once.
-- LifeOS Supabase project only, never the health app's.
do $$
declare
  c record;
  n bigint;
begin
  for c in
    select col.table_name, col.column_name
    from information_schema.columns col
    join information_schema.tables t on t.table_schema = col.table_schema and t.table_name = col.table_name
    where col.table_schema = 'public' and col.data_type = 'jsonb' and t.table_type = 'BASE TABLE'
  loop
    execute format(
      $q$update %I set %I = (%I #>> '{}')::jsonb
         where jsonb_typeof(%I) = 'string' and left(ltrim(%I #>> '{}'), 1) in ('{', '[')$q$,
      c.table_name, c.column_name, c.column_name, c.column_name, c.column_name);
    get diagnostics n = row_count;
    if n > 0 then raise notice 'fixed % row(s) in %.%', n, c.table_name, c.column_name; end if;
  end loop;
end $$;
