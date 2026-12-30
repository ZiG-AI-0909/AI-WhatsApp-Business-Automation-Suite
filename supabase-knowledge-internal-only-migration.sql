-- =============================================================
-- Knowledge Base audience isolation: internal_only flag.
-- Run this in: Supabase Dashboard → SQL Editor → New Query
-- AFTER supabase-multitenant-migration.sql
--
-- WHY: documents marked internal_only must never reach a customer through
-- the WhatsApp auto-reply bot.
--
-- SAFE BY DEFAULT: false means "visible to both audiences", so every
-- existing document keeps its current behaviour — no backfill needed
-- for regular content. Existing Platform Help documents are kept hidden
-- from customer replies below (idempotent).
-- =============================================================

-- 1. Add the flag (no-op if this migration already ran).
alter table public.knowledge_documents
    add column if not exists internal_only boolean not null default false;

comment on column public.knowledge_documents.internal_only is
    'true = internal staff content only: excluded from the customer-facing WhatsApp auto-reply';

-- 2. Mark the seeded platform-help documents internal-only. Matches by
-- category so it also catches any manual re-uploads of the same guide.
update public.knowledge_documents
set internal_only = true
where category = 'Platform Help'
  and internal_only = false;
