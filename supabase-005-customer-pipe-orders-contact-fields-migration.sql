-- Customer pipe order form: Bill To, Ship To, GST number and pincode.
-- Additive and safe to re-run. No defaults are backfilled because older
-- enquiries were submitted before these fields existed.

alter table public.customer_pipe_orders
  add column if not exists billing_address text,
  add column if not exists shipping_address text,
  add column if not exists gst_number text,
  add column if not exists pincode text;

-- Verification:
-- select column_name, data_type from information_schema.columns
-- where table_schema='public' and table_name='customer_pipe_orders'
-- and column_name in ('billing_address','shipping_address','gst_number','pincode');

-- Rollback:
-- alter table public.customer_pipe_orders
--   drop column if exists pincode, drop column if exists gst_number,
--   drop column if exists shipping_address, drop column if exists billing_address;
