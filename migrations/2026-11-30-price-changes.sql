-- Prices page, phase 2: changing prices. Run once in the Supabase SQL editor. Safe to run again.
--
-- Flow: the owner confirms one or more price changes on the Prices page. The dashboard adds one
-- cmdr_price_changes row per item (status 'pending', all with the same batch_id) and one
-- cmdr_requests row (kind 'price_change', same batch_id). The store PC reads each item from
-- the Commander, saves the new price (uPLUs, prices user), reads it back and fills in the row.
-- cmdr_price_changes is also the change log: rows are never deleted or edited by the owner.

-- 1. A new request kind, and the batch it points at.
alter table public.cmdr_requests drop constraint if exists cmdr_requests_kind_check;
alter table public.cmdr_requests add constraint cmdr_requests_kind_check
  check (kind in ('live', 'day', 'backfill', 'pricebook', 'price_change'));
alter table public.cmdr_requests add column if not exists batch_id uuid;

-- 2. One row per price change: the request and what happened.
create table if not exists public.cmdr_price_changes (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null,
  requested_at timestamptz not null default now(),
  requested_by uuid default auth.uid(),
  requested_from text,
  upc text not null check (upc ~ '^\d{1,14}$'),
  modifier text not null default '000' check (modifier ~ '^\d{3}$'),
  description text not null default '',
  old_price numeric(10, 2),
  new_price numeric(10, 2) not null check (new_price > 0 and new_price < 1000),
  status text not null default 'pending'
    check (status in ('pending', 'running', 'done', 'unchanged', 'mismatch', 'refused', 'error')),
  register_before numeric(10, 2),
  register_after numeric(10, 2),
  message text,
  finished_at timestamptz
);
create index if not exists cmdr_price_changes_batch on public.cmdr_price_changes (batch_id);
create index if not exists cmdr_price_changes_recent on public.cmdr_price_changes (requested_at desc);

-- 3. Access. The owner adds pending rows and reads them; the station reads them and fills in
-- the result columns only. Nobody can delete through the API.
alter table public.cmdr_price_changes enable row level security;
revoke all on public.cmdr_price_changes from anon;
revoke delete, truncate on public.cmdr_price_changes from authenticated;

drop policy if exists "Admins read cmdr_price_changes" on public.cmdr_price_changes;
create policy "Admins read cmdr_price_changes" on public.cmdr_price_changes for select to authenticated using ((select public.is_admin()));
drop policy if exists "Admins request price changes" on public.cmdr_price_changes;
create policy "Admins request price changes" on public.cmdr_price_changes for insert to authenticated
  with check ((select public.is_admin()) and status = 'pending' and requested_by = (select auth.uid())
    and register_before is null and register_after is null and finished_at is null);
drop policy if exists "Station reads cmdr_price_changes" on public.cmdr_price_changes;
create policy "Station reads cmdr_price_changes" on public.cmdr_price_changes for select to authenticated using ((select public.is_station()));
drop policy if exists "Station records price change results" on public.cmdr_price_changes;
create policy "Station records price change results" on public.cmdr_price_changes for update to authenticated
  using ((select public.is_station())) with check ((select public.is_station()));
-- An update may only touch the result columns.
revoke update on public.cmdr_price_changes from authenticated;
grant update (status, register_before, register_after, message, finished_at) on public.cmdr_price_changes to authenticated;
