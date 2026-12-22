-- Money upgrade (server): Gmail that says when it stops, alerts the phone picks up, and emails the
-- code couldn't read kept for later instead of going to Claude in the background.

-- Google said the sign-in is no longer valid: keep the connection (and its settings), mark it, and ask
-- the person to reconnect instead of quietly forgetting it.
alter table google_account add column if not exists needs_reconnect_at timestamptz;
-- When Gmail was last read for spends, for "Gmail: last read 14 min ago" and the quiet-inbox watchdog.
alter table google_account add column if not exists gmail_read_at timestamptz;

-- Things about money worth a notification: a big or unusual spend, Gmail needing a reconnect, Gmail
-- gone quiet. The phone pulls unseen ones (on open and in its hourly background task) and notifies.
create table if not exists money_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  kind text not null check (kind in ('big_spend', 'unusual', 'double_charge', 'new_payee', 'gmail_reconnect', 'gmail_quiet')),
  -- one alert per thing: re-running a check never notifies twice
  key text not null,
  title text not null,
  body text,
  url text,
  spend_id uuid references spends (id) on delete cascade,
  seen_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, key)
);
create index if not exists money_alerts_unseen on money_alerts (user_id, created_at) where seen_at is null;

-- Bank emails that look like a payment but the code couldn't read. Background sync never sends them to
-- Claude; "Let Claude read these" in Sort unknowns does, on tap.
create table if not exists spend_unread (
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  gmail_id text not null,
  subject text not null,
  sender text,
  at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (user_id, gmail_id)
);

do $$
declare t text;
begin
  foreach t in array array['money_alerts', 'spend_unread'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid())', t);
    execute format('grant select, insert, update, delete on %I to lifeos_app', t);
  end loop;
end $$;

-- Money that came in was filed as a "purchase"; it is income (or a transfer from yourself).
update spends set kind = 'income' where direction = 'credit' and kind = 'purchase';
