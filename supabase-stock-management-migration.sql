-- Stock management data. All reads and writes go through the authenticated
-- backend service role; RLS intentionally has no client policies.
-- Extend the existing team permission constraint without rerunning its seed
-- statements, which can reset an existing member's permission selection.
do $$ begin
  if to_regclass('public.team_members') is not null then
    execute 'alter table public.team_members drop constraint if exists team_members_permissions_check';
    execute 'alter table public.team_members add constraint team_members_permissions_check check (permissions <@ array[''whatsapp'', ''documents'', ''proforma'', ''ask_ai'', ''stock'', ''orders'', ''vendor_kyc'', ''technicians'', ''storage'', ''settings'']::text[])';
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
-- Public customer enquiries submitted through /customer-pipe-order.
create table if not exists public.customer_pipe_orders (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  customer_name text not null check (char_length(customer_name) between 2 and 120),
  mobile text not null check (mobile ~ '^[6-9][0-9]{9}$'),
  email text,
  delivery_location text not null check (char_length(delivery_location) between 4 and 500),
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  remarks text,
  status text not null default 'received' check (status in ('received','approved','ready_for_dispatch','dispatched')),
  updated_at timestamptz not null default now(),
  submitter_ip text,
  submitter_user_agent text,
  submitted_at timestamptz not null default now()
);
alter table public.customer_pipe_orders add column if not exists updated_at timestamptz not null default now();
alter table public.customer_pipe_orders drop constraint if exists customer_pipe_orders_status_check;
update public.customer_pipe_orders set status = case when status in ('approved','confirmed') then 'approved' when status = 'dispatched' then 'dispatched' else 'received' end;
alter table public.customer_pipe_orders alter column status set default 'received';
alter table public.customer_pipe_orders add constraint customer_pipe_orders_status_check check (status in ('received','approved','ready_for_dispatch','dispatched'));
create index if not exists customer_pipe_orders_submitted_idx on public.customer_pipe_orders(submitted_at desc);
alter table public.customer_pipe_orders enable row level security;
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
