-- Adds the "approved for dispatch" stage between production approval and dispatch.
-- Run this against an existing database that already has customer_pipe_orders.

alter table public.customer_pipe_orders drop constraint if exists customer_pipe_orders_status_check;
alter table public.customer_pipe_orders add constraint customer_pipe_orders_status_check
  check (status in ('received', 'approved', 'ready_for_dispatch', 'dispatched'));
