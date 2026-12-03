-- Spends: remember category fixes per merchant, so the next spend at the same place lands right.
-- LifeOS Supabase project only.

alter table spends add column if not exists merchant_key text;
create index if not exists spends_merchant_key on spends (merchant_key) where deleted_at is null;

-- One row per merchant Saksham re-categorised. merchant_key is the merchant name lower-cased,
-- with a UPI handle's @bank part and punctuation removed ("swiggy@icici" and "SWIGGY" -> "swiggy").
create table if not exists spend_rules (
  merchant_key text primary key,
  category text not null,
  updated_at timestamptz not null default now()
);

alter table spend_rules enable row level security;
