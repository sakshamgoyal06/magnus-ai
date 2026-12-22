-- Each person's own Magnus Health link: their read-only `lifeos` token from the health app, kept on
-- their health_summaries row (row-level security: only they and the server's jobs see it).
-- To link someone: insert into health_summaries (user_id, token) values ('<their LifeOS user id>', 'mgt_…')
--   on conflict (user_id) do update set token = excluded.token;
alter table health_summaries add column if not exists token text check (token is null or token like 'mgt\_%');
