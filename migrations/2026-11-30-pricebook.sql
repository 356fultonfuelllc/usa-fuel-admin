-- Prices page, phase 1 (read-only): the Commander's PLU price book, read by the store PC.
-- Run once in the Supabase SQL editor. Safe to run again.
--
-- Flow: the dashboard adds a cmdr_requests row with kind = 'pricebook'; the store PC reads
-- every PLU from the Commander (vPLUs, read-only), adds a cmdr_pricebook_pulls row, upserts
-- each PLU into cmdr_pricebook with last_pull = that row, then marks the pull complete.
-- Nothing is ever deleted: a PLU removed at the register just stops being in the latest pull.

-- 1. A new request kind.
alter table public.cmdr_requests drop constraint if exists cmdr_requests_kind_check;
alter table public.cmdr_requests add constraint cmdr_requests_kind_check
  check (kind in ('live', 'day', 'backfill', 'pricebook'));

-- 2. One row per refresh, with the names behind the department/tax/fee numbers.
create table if not exists public.cmdr_pricebook_pulls (
  id uuid primary key default gen_random_uuid(),
  pulled_at timestamptz not null default now(),
  request_id uuid references public.cmdr_requests (id),
  plu_count integer not null default 0,
  pages integer,
  lookups jsonb not null default '{}'::jsonb,
  complete boolean not null default false
);
create index if not exists cmdr_pricebook_pulls_latest on public.cmdr_pricebook_pulls (pulled_at desc) where complete;

-- 3. One row per PLU (UPC + modifier), as last read from the Commander.
create table if not exists public.cmdr_pricebook (
  upc text not null check (upc ~ '^\d{1,14}$'),
  modifier text not null default '000' check (modifier ~ '^\d{3}$'),
  description text not null default '',
  price numeric(10, 2),
  sell_unit numeric(10, 3),
  department integer,
  product_code integer,
  fees jsonb not null default '[]'::jsonb,
  taxes jsonb not null default '[]'::jsonb,
  flags jsonb not null default '[]'::jsonb,
  id_checks jsonb not null default '[]'::jsonb,
  blue_laws jsonb not null default '[]'::jsonb,
  max_qty numeric(10, 2),
  extra jsonb not null default '{}'::jsonb,
  last_pull uuid references public.cmdr_pricebook_pulls (id),
  updated_at timestamptz not null default now(),
  primary key (upc, modifier)
);
create index if not exists cmdr_pricebook_last_pull on public.cmdr_pricebook (last_pull);

-- 4. Access: the owner reads; the station writes. No one may delete through the API.
alter table public.cmdr_pricebook_pulls enable row level security;
alter table public.cmdr_pricebook enable row level security;
revoke all on public.cmdr_pricebook_pulls from anon;
revoke all on public.cmdr_pricebook from anon;
revoke delete, truncate on public.cmdr_pricebook_pulls from authenticated;
revoke delete, truncate on public.cmdr_pricebook from authenticated;

drop policy if exists "Admins read cmdr_pricebook_pulls" on public.cmdr_pricebook_pulls;
create policy "Admins read cmdr_pricebook_pulls" on public.cmdr_pricebook_pulls for select to authenticated using ((select public.is_admin()));
drop policy if exists "Station reads cmdr_pricebook_pulls" on public.cmdr_pricebook_pulls;
create policy "Station reads cmdr_pricebook_pulls" on public.cmdr_pricebook_pulls for select to authenticated using ((select public.is_station()));
drop policy if exists "Station inserts cmdr_pricebook_pulls" on public.cmdr_pricebook_pulls;
create policy "Station inserts cmdr_pricebook_pulls" on public.cmdr_pricebook_pulls for insert to authenticated with check ((select public.is_station()));
drop policy if exists "Station completes cmdr_pricebook_pulls" on public.cmdr_pricebook_pulls;
create policy "Station completes cmdr_pricebook_pulls" on public.cmdr_pricebook_pulls for update to authenticated
  using ((select public.is_station())) with check ((select public.is_station()));
-- The station may only flip `complete` on a pull it already added.
revoke update on public.cmdr_pricebook_pulls from authenticated;
grant update (complete) on public.cmdr_pricebook_pulls to authenticated;

drop policy if exists "Admins read cmdr_pricebook" on public.cmdr_pricebook;
create policy "Admins read cmdr_pricebook" on public.cmdr_pricebook for select to authenticated using ((select public.is_admin()));
drop policy if exists "Station reads cmdr_pricebook" on public.cmdr_pricebook;
create policy "Station reads cmdr_pricebook" on public.cmdr_pricebook for select to authenticated using ((select public.is_station()));
drop policy if exists "Station inserts cmdr_pricebook" on public.cmdr_pricebook;
create policy "Station inserts cmdr_pricebook" on public.cmdr_pricebook for insert to authenticated with check ((select public.is_station()));
drop policy if exists "Station updates cmdr_pricebook" on public.cmdr_pricebook;
create policy "Station updates cmdr_pricebook" on public.cmdr_pricebook for update to authenticated
  using ((select public.is_station())) with check ((select public.is_station()));
