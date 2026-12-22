-- Sort unknowns: Claude's pick for a spend it wasn't sure enough to file ({category, kind, reason}),
-- shown pre-selected for the person to confirm. Cleared once the spend is sorted.
alter table spends add column if not exists suggestion jsonb;
