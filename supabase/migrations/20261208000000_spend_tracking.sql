-- Spend tracking: one row per real payment (spends), every report of it (spend_evidence), the why,
-- splits, refunds and possible duplicates. LifeOS Supabase project only, never the health app's.
--
-- A payment can be reported several times: the person tells Magnus in chat, the bank emails, PhonePe
-- emails. Each report is a row in spend_evidence pointing at one spend, so totals count it once and a
-- wrong merge can be undone by moving the evidence out again. Email bodies are never stored: only the
-- parsed fields, a short masked line, and a keyed hash of the UPI reference number.

-- ---------- spends: the payment ----------
alter table spends add column if not exists reason text;
alter table spends add column if not exists notes text;
-- who wrote the reason: 'you' (said or typed it) or 'magnus' (inferred, shown as a guess)
alter table spends add column if not exists reason_by text;
alter table spends add column if not exists my_share numeric(14, 2);
alter table spends add column if not exists split_with text;
alter table spends add column if not exists settled_at timestamptz;
alter table spends add column if not exists kind text not null default 'purchase';
alter table spends add column if not exists essential boolean;
alter table spends add column if not exists paid_via text;
alter table spends add column if not exists time_precision text not null default 'exact';
alter table spends add column if not exists status text not null default 'confirmed';
alter table spends add column if not exists duplicate_of uuid references spends (id) on delete set null;
alter table spends add column if not exists refund_of uuid references spends (id) on delete set null;
alter table spends add column if not exists capture_id uuid references captures (id) on delete set null;
alter table spends add column if not exists merchant_raw text;
-- the person looked at it (answered "what was this?", or tapped it in Activity)
alter table spends add column if not exists reviewed_at timestamptz;

alter table spends drop constraint if exists spends_source_check;
alter table spends add constraint spends_source_check check (source in ('gmail', 'manual', 'chat', 'app'));
alter table spends drop constraint if exists spends_kind_check;
alter table spends add constraint spends_kind_check
  check (kind in ('purchase', 'refund', 'reversal', 'transfer', 'cash_withdrawal', 'wallet_load', 'income', 'settlement'));
alter table spends drop constraint if exists spends_status_check;
alter table spends add constraint spends_status_check check (status in ('confirmed', 'possible_duplicate', 'void'));
alter table spends drop constraint if exists spends_precision_check;
alter table spends add constraint spends_precision_check check (time_precision in ('exact', 'day'));
alter table spends drop constraint if exists spends_paid_via_check;
alter table spends add constraint spends_paid_via_check check (paid_via is null or paid_via in ('upi', 'card', 'netbanking', 'cash', 'wallet'));
alter table spends drop constraint if exists spends_share_check;
alter table spends add constraint spends_share_check check (my_share is null or (my_share >= 0 and my_share <= amount));

create index if not exists spends_user_when on spends (user_id, spent_at desc) where deleted_at is null;
create index if not exists spends_review on spends (user_id) where deleted_at is null and reviewed_at is null;

-- ---------- spend_evidence: each report of a payment ----------
create table if not exists spend_evidence (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default lifeos_uid() references users (id) on delete cascade,
  spend_id uuid not null references spends (id) on delete cascade,
  source text not null check (source in ('chat', 'app', 'gmail')),
  gmail_id text,
  -- the bank or app that sent it ("HDFC Bank", "PhonePe"); for chat, null
  sender text,
  at timestamptz not null,
  amount numeric(14, 2) not null check (amount >= 0),
  direction text not null check (direction in ('debit', 'credit')),
  -- HMAC of the UPI reference (RRN/UTR), keyed per server and user: the same payment's bank and app
  -- emails share it, and the number itself is never stored
  ref_hash text,
  account text,
  merchant_raw text,
  -- masked one-line excerpt for email; the person's own words for chat
  excerpt text,
  parsed_by text,
  match text not null default 'new' check (match in ('new', 'exact_ref', 'scored', 'user_merged')),
  capture_id uuid references captures (id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists spend_evidence_gmail on spend_evidence (user_id, gmail_id) where gmail_id is not null;
create index if not exists spend_evidence_ref on spend_evidence (user_id, ref_hash) where ref_hash is not null;
create index if not exists spend_evidence_spend on spend_evidence (spend_id);

alter table spend_evidence enable row level security;
drop policy if exists own_rows on spend_evidence;
create policy own_rows on spend_evidence to lifeos_app using (user_id = lifeos_uid()) with check (user_id = lifeos_uid());
grant select, insert, update, delete on spend_evidence to lifeos_app;

-- Every spend already read from Gmail gets its email as evidence.
insert into spend_evidence (user_id, spend_id, source, gmail_id, sender, at, amount, direction, account, merchant_raw, excerpt, parsed_by)
select s.user_id, s.id, 'gmail', s.gmail_id, s.bank, s.spent_at, s.amount, s.direction, s.account, s.merchant, s.original_text, s.parsed_by
from spends s
where s.gmail_id is not null
  and not exists (select 1 from spend_evidence e where e.user_id = s.user_id and e.gmail_id = s.gmail_id);

-- ---------- spend_rules: what the person taught Magnus about a merchant or person ----------
alter table spend_rules add column if not exists essential boolean;
alter table spend_rules add column if not exists reason text;
-- monthly sweep answer for a subscription: 'keep' or 'cancel'
alter table spend_rules add column if not exists subscription text;
alter table spend_rules alter column category drop not null;
alter table spend_rules drop constraint if exists spend_rules_subscription_check;
alter table spend_rules add constraint spend_rules_subscription_check check (subscription is null or subscription in ('keep', 'cancel'));
