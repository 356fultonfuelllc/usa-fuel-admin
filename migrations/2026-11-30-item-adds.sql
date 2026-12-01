-- Prices page, phase 3: adding items. Run once in the Supabase SQL editor. Safe to run again.
-- New items go through the same queue and change log as price changes (cmdr_price_changes),
-- with action = 'add' and the preset's department, product code, fees, taxes and ID check in
-- `item`. old_price stays empty for an add.

alter table public.cmdr_price_changes add column if not exists action text not null default 'price';
alter table public.cmdr_price_changes drop constraint if exists cmdr_price_changes_action_check;
alter table public.cmdr_price_changes add constraint cmdr_price_changes_action_check check (action in ('price', 'add'));
alter table public.cmdr_price_changes add column if not exists item jsonb;
