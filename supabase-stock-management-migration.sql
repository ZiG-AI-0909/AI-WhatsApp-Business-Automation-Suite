-- Stock management data. All reads and writes go through the authenticated
-- backend service role; RLS intentionally has no client policies.
-- Extend the existing team permission constraint without rerunning its seed
-- statements, which can reset an existing member's permission selection.
do $$ begin
  if to_regclass('public.team_members') is not null then
    execute 'alter table public.team_members drop constraint if exists team_members_permissions_check';
    execute 'alter table public.team_members add constraint team_members_permissions_check check (permissions <@ array[''whatsapp'', ''documents'', ''proforma'', ''ask_ai'', ''stock'', ''vendor_kyc'', ''technicians'', ''storage'', ''settings'']::text[])';
  end if;
end $$;

create table if not exists public.stock_products (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  product_code text not null,
  product_name text not null,
  category text not null default 'Uncategorized',
  size text not null default '',
  unit text not null default 'pcs',
  minimum_stock numeric(14,3) not null default 0 check (minimum_stock >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(owner_id, product_code)
);
create table if not exists public.stock_locations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  location_name text not null,
  location_type text not null default 'unclassified',
  created_at timestamptz not null default now(),
  unique(owner_id, location_name, location_type)
);
create table if not exists public.stock_transactions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null references public.stock_products(id) on delete restrict,
  transaction_type text not null check (transaction_type in ('opening_stock','production','received','dispatch','adjustment','transfer','allocation')),
  quantity numeric(14,3) not null check (quantity > 0),
  source_location_id uuid references public.stock_locations(id) on delete restrict,
  destination_location_id uuid references public.stock_locations(id) on delete restrict,
  reference_number text,
  remarks text,
  transaction_date timestamptz not null default now(),
  created_by text,
  created_at timestamptz not null default now()
);
create table if not exists public.stock_allocations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null references public.stock_products(id) on delete restrict,
  location_id uuid not null references public.stock_locations(id) on delete restrict,
  allocated_quantity numeric(14,3) not null check (allocated_quantity >= 0),
  allocation_date date not null default current_date,
  status text not null default 'allocated' check (status in ('allocated','pending','dispatched','cancelled')),
  reference_number text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(owner_id, product_id, location_id, allocation_date)
);
create table if not exists public.stock_imports (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  import_key text not null,
  source_name text not null,
  row_count integer not null default 0,
  imported_by text,
  created_at timestamptz not null default now(),
  unique(owner_id, import_key)
);
create table if not exists public.stock_import_rows (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references public.stock_imports(id) on delete cascade,
  source_row integer not null,
  product_name text not null,
  source_data jsonb not null,
  validation_errors text[] not null default '{}',
  imported boolean not null default false,
  created_at timestamptz not null default now(),
  unique(import_id, source_row)
);
create index if not exists stock_products_owner_name_idx on public.stock_products(owner_id, product_name);
create index if not exists stock_tx_owner_product_date_idx on public.stock_transactions(owner_id, product_id, transaction_date desc);
create index if not exists stock_alloc_owner_product_idx on public.stock_allocations(owner_id, product_id, status);
create index if not exists stock_alloc_owner_location_idx on public.stock_allocations(owner_id, location_id, status);
alter table public.stock_products enable row level security;
alter table public.stock_locations enable row level security;
alter table public.stock_transactions enable row level security;
alter table public.stock_allocations enable row level security;
alter table public.stock_imports enable row level security;
alter table public.stock_import_rows enable row level security;

-- Serialize balance-changing writes per product so two simultaneous dispatches
-- or allocations cannot both spend the same available quantity.
create or replace function public.stock_record_transaction(
  p_owner_id uuid, p_product_id uuid, p_transaction_type text, p_quantity numeric,
  p_reference_number text default null, p_remarks text default null,
  p_transaction_date timestamptz default now(), p_created_by text default null,
  p_source_location_id uuid default null, p_destination_location_id uuid default null
) returns public.stock_transactions
language plpgsql security definer set search_path = ''
as $$
declare current_balance numeric; reserved numeric; result public.stock_transactions;
begin
  if p_quantity is null or p_quantity <= 0 or p_quantity > 99999999999.999 then raise exception 'Quantity must be positive and within supported limits.'; end if;
  if p_transaction_type not in ('opening_stock','production','received','dispatch','adjustment','transfer') then raise exception 'Unsupported transaction type.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text || ':' || p_product_id::text, 0));
  if not exists(select 1 from public.stock_products where id=p_product_id and owner_id=p_owner_id) then raise exception 'Product not found.'; end if;
  if p_transaction_type='transfer' and (p_source_location_id is null or p_destination_location_id is null or p_source_location_id=p_destination_location_id) then raise exception 'Transfer requires two different locations.'; end if;
  if p_source_location_id is not null and not exists(select 1 from public.stock_locations where id=p_source_location_id and owner_id=p_owner_id) then raise exception 'Source location not found.'; end if;
  if p_destination_location_id is not null and not exists(select 1 from public.stock_locations where id=p_destination_location_id and owner_id=p_owner_id) then raise exception 'Destination location not found.'; end if;
  select coalesce(sum(case when transaction_type in ('opening_stock','production','received','adjustment') then quantity when transaction_type='dispatch' then -quantity else 0 end),0)
    into current_balance from public.stock_transactions where owner_id=p_owner_id and product_id=p_product_id;
  select coalesce(sum(allocated_quantity),0) into reserved from public.stock_allocations where owner_id=p_owner_id and product_id=p_product_id and status in ('allocated','pending');
  if p_transaction_type='dispatch' and p_quantity > current_balance-reserved then raise exception 'Dispatch exceeds available stock (% available).', current_balance-reserved; end if;
  insert into public.stock_transactions(owner_id,product_id,transaction_type,quantity,reference_number,remarks,transaction_date,created_by,source_location_id,destination_location_id)
    values(p_owner_id,p_product_id,p_transaction_type,p_quantity,p_reference_number,p_remarks,p_transaction_date,p_created_by,p_source_location_id,p_destination_location_id) returning * into result;
  return result;
end $$;

create or replace function public.stock_set_allocation(
  p_owner_id uuid, p_product_id uuid, p_location_id uuid, p_quantity numeric,
  p_allocation_date date default current_date, p_created_by text default null
) returns public.stock_allocations
language plpgsql security definer set search_path = ''
as $$
declare current_balance numeric; reserved numeric; existing numeric; result public.stock_allocations;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Allocation quantity must be positive.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text || ':' || p_product_id::text, 0));
  if not exists(select 1 from public.stock_products where id=p_product_id and owner_id=p_owner_id) or not exists(select 1 from public.stock_locations where id=p_location_id and owner_id=p_owner_id) then raise exception 'Product or location not found.'; end if;
  select coalesce(sum(case when transaction_type in ('opening_stock','production','received','adjustment') then quantity when transaction_type='dispatch' then -quantity else 0 end),0)
    into current_balance from public.stock_transactions where owner_id=p_owner_id and product_id=p_product_id;
  select coalesce(sum(allocated_quantity),0) into reserved from public.stock_allocations where owner_id=p_owner_id and product_id=p_product_id and status in ('allocated','pending');
  select coalesce((select allocated_quantity from public.stock_allocations where owner_id=p_owner_id and product_id=p_product_id and location_id=p_location_id and allocation_date=p_allocation_date and status in ('allocated','pending')),0) into existing;
  if p_quantity > current_balance-reserved+existing then raise exception 'Allocation exceeds available stock (% available).', current_balance-reserved+existing; end if;
  insert into public.stock_allocations(owner_id,product_id,location_id,allocated_quantity,allocation_date,status,created_by)
    values(p_owner_id,p_product_id,p_location_id,p_quantity,p_allocation_date,'allocated',p_created_by)
    on conflict(owner_id,product_id,location_id,allocation_date) do update set allocated_quantity=excluded.allocated_quantity,status='allocated',updated_at=now(),created_by=excluded.created_by
    returning * into result;
  return result;
end $$;
revoke all on function public.stock_record_transaction(uuid,uuid,text,numeric,text,text,timestamptz,text,uuid,uuid) from public, anon, authenticated;
revoke all on function public.stock_set_allocation(uuid,uuid,uuid,numeric,date,text) from public, anon, authenticated;
grant execute on function public.stock_record_transaction(uuid,uuid,text,numeric,text,text,timestamptz,text,uuid,uuid) to service_role;
grant execute on function public.stock_set_allocation(uuid,uuid,uuid,numeric,date,text) to service_role;
