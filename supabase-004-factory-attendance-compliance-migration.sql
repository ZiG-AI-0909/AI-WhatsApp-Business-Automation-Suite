-- Factory ERP Phase 4B: shift compliance, HR punch ingestion and corrections.
-- Run after supabase-002-factory-attendance-allocation-migration.sql.
-- Compliance values are never defaulted: null means "not configured".

alter table public.factory_shifts
  add column if not exists early_out_tolerance_minutes integer
  check (early_out_tolerance_minutes is null or early_out_tolerance_minutes >= 0);

insert into public.factory_settings(setting_key, setting_value)
values ('hr_sync_stale_minutes', '120'::jsonb)
on conflict(setting_key) do nothing;

-- One row per machine/HR source. Only the SHA-256 of the API key is stored;
-- the plain key is shown once when the source is created.
create table if not exists public.factory_punch_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) between 2 and 80),
  key_hash text not null unique check (key_hash ~ '^[a-f0-9]{64}$'),
  department_id uuid references public.factory_departments(id) on delete restrict,
  active boolean not null default true,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

-- A correction never changes or deletes the original punch. It records the
-- attendance summary before/after and needs a second approver.
create table if not exists public.factory_attendance_corrections (
  id uuid primary key default gen_random_uuid(),
  attendance_id uuid not null references public.factory_attendance(id) on delete restrict,
  employee_id uuid not null references public.factory_employees(id) on delete restrict,
  shift_id uuid not null references public.factory_shifts(id) on delete restrict,
  shift_date date not null,
  original_values jsonb not null,
  corrected_values jsonb not null,
  reason text not null check (length(trim(reason)) between 3 and 500),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  approved_by uuid references auth.users(id) on delete restrict,
  approved_at timestamptz,
  decision_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'approved' or (approved_by is not null and approved_by <> requested_by and approved_at is not null))
);

create index if not exists factory_corrections_pending_idx on public.factory_attendance_corrections(status, shift_date);
create index if not exists factory_corrections_employee_idx on public.factory_attendance_corrections(employee_id, shift_date);

alter table public.factory_punch_sources enable row level security;
alter table public.factory_attendance_corrections enable row level security;
revoke all on public.factory_punch_sources from anon,authenticated;
revoke all on public.factory_attendance_corrections from anon,authenticated;
grant select,insert,update,delete on public.factory_punch_sources to service_role;
grant select,insert,update,delete on public.factory_attendance_corrections to service_role;

drop trigger if exists factory_punch_sources_no_delete on public.factory_punch_sources;
create trigger factory_punch_sources_no_delete before delete on public.factory_punch_sources
for each row execute function public.factory_phase4_no_delete();

drop trigger if exists factory_corrections_no_delete on public.factory_attendance_corrections;
create trigger factory_corrections_no_delete before delete on public.factory_attendance_corrections
for each row execute function public.factory_phase4_no_delete();

drop trigger if exists factory_punch_sources_phase4_audit on public.factory_punch_sources;
create trigger factory_punch_sources_phase4_audit after insert or update on public.factory_punch_sources
for each row execute function public.factory_audit_row();

drop trigger if exists factory_corrections_phase4_audit on public.factory_attendance_corrections;
create trigger factory_corrections_phase4_audit after insert or update on public.factory_attendance_corrections
for each row execute function public.factory_audit_row();


-- Include correction requesters/approvers in the audit actor resolution.
create or replace function public.factory_audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare oldj jsonb; newj jsonb; rid text; changed text[];
begin
  if tg_op='DELETE' then raise exception 'Factory records cannot be hard-deleted; deactivate or void with a reason.'; end if;
  oldj := case when tg_op='UPDATE' then to_jsonb(old) else null end;
  newj := to_jsonb(new);
  rid := coalesce(newj->>'id',newj->>'user_id',newj->>'counter_name','unknown');
  if tg_op='UPDATE' then select coalesce(array_agg(k),'{}') into changed from jsonb_each(newj) e(k,v) where oldj->k is distinct from v;
  else changed := array(select jsonb_object_keys(newj)); end if;
  insert into public.factory_audit_log(table_name,record_id,action,old_row,new_row,changed_fields,changed_by,changed_at,reason,request_id)
  values(tg_table_name,rid,lower(tg_op),oldj,newj,changed,
    coalesce(nullif(current_setting('app.factory_actor_id',true),''),nullif(current_setting('request.jwt.claim.sub',true),''),nullif(newj->>'updated_by',''),nullif(newj->>'created_by',''),nullif(newj->>'granted_by',''),nullif(newj->>'committed_by',''),nullif(newj->>'supervisor_id',''),nullif(newj->>'user_id',''),nullif(newj->>'voided_by',''),nullif(newj->>'requested_by',''),nullif(newj->>'approved_by',''))::uuid,
    now(),coalesce(nullif(current_setting('app.change_reason',true),''),nullif(newj->>'reason',''),nullif(newj->>'void_reason','')),nullif(current_setting('app.request_id',true),''));
  return new;
end;
$$;
revoke all on function public.factory_audit_row() from public,anon,authenticated;
grant execute on function public.factory_audit_row() to service_role;

-- Verification:
-- select column_name from information_schema.columns where table_name='factory_shifts' and column_name='early_out_tolerance_minutes';
-- select tablename,policyname from pg_policies where schemaname='public' and tablename in ('factory_punch_sources','factory_attendance_corrections');
