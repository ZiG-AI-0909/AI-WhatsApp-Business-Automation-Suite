-- Factory ERP Phase 2: shared access, master data, and confirmed workbook import.
-- Run manually in Supabase SQL Editor against the inspected Sudarshan project.
-- Rollback: disable FACTORY_MODULE_ENABLED, export any factory data to retain,
-- then drop the factory_commit_workbook_import function and factory_* objects in
-- reverse dependency order. Do not run a blanket DROP in production.

create extension if not exists btree_gist;

create table if not exists public.factory_departments (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code = upper(code)),
  name text not null unique,
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

create table if not exists public.factory_import_batches (
  id uuid primary key default gen_random_uuid(),
  file_hash text not null unique check (file_hash ~ '^[a-f0-9]{64}$'),
  source_name text not null,
  status text not null default 'committed' check (status in ('committed','failed')),
  counts jsonb not null default '{}'::jsonb,
  decisions jsonb not null default '{}'::jsonb,
  committed_by uuid not null references auth.users(id),
  committed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.factory_shifts (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null unique,
  start_time time not null,
  end_time time not null,
  crosses_midnight boolean not null default false,
  grace_minutes integer check (grace_minutes is null or grace_minutes >= 0),
  break_minutes integer check (break_minutes is null or break_minutes >= 0),
  regular_minutes integer check (regular_minutes is null or regular_minutes > 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  check (start_time <> end_time)
);

create table if not exists public.factory_shift_overtime_rules (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid references public.factory_shifts(id) on delete restrict,
  department_id uuid references public.factory_departments(id) on delete restrict,
  overtime_after_minutes integer check (overtime_after_minutes is null or overtime_after_minutes >= 0),
  minimum_overtime_minutes integer check (minimum_overtime_minutes is null or minimum_overtime_minutes >= 0),
  rounding_minutes integer check (rounding_minutes is null or rounding_minutes >= 0),
  requires_approval boolean,
  multiplier numeric(6,3) check (multiplier is null or multiplier > 0),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  check (shift_id is not null or department_id is not null)
);

create table if not exists public.factory_machines (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references public.factory_departments(id) on delete restrict,
  machine_no text not null,
  name text not null,
  machine_type text,
  capacity numeric(14,3) check (capacity is null or capacity >= 0),
  capacity_unit text,
  kind text not null default 'machine' check (kind in ('machine','work_area')),
  operational_status text not null default 'not_specified'
    check (operational_status in ('running','idle','under_maintenance','breakdown','not_operational','not_specified')),
  maintenance_notes text,
  active boolean not null default true,
  source_sheet text,
  source_row integer,
  source_raw_text text,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  unique (department_id, machine_no)
);

create table if not exists public.factory_employees (
  id uuid primary key default gen_random_uuid(),
  employee_code text not null unique,
  full_name text not null,
  normalized_name text not null,
  department_id uuid not null references public.factory_departments(id) on delete restrict,
  assigned_department_id uuid references public.factory_departments(id) on delete restrict,
  designation text not null default '',
  primary_role text not null check (primary_role in ('operator','helper','supervisor','staff','other')),
  employment_status text not null default 'unspecified'
    check (employment_status in ('permanent','temporary','contract','unspecified')),
  active boolean not null default true,
  date_of_joining date,
  phone text,
  email text,
  biometric_id text unique,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  import_batch_id uuid references public.factory_import_batches(id) on delete restrict,
  source_sheet text,
  source_row integer,
  source_raw_text text,
  source_assignment_note text,
  notes text,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

create table if not exists public.factory_user_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('admin','supervisor','production_staff','hr_attendance','viewer')),
  active boolean not null default true,
  granted_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, role)
);

create table if not exists public.factory_user_departments (
  user_id uuid not null references auth.users(id) on delete cascade,
  department_id uuid not null references public.factory_departments(id) on delete cascade,
  active boolean not null default true,
  granted_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, department_id)
);

create table if not exists public.factory_designation_role_mappings (
  designation_normalized text primary key,
  designation text not null,
  primary_role text not null check (primary_role in ('operator','helper','supervisor','staff','other')),
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

create table if not exists public.factory_counters (
  counter_name text primary key,
  last_number bigint not null default 0 check (last_number >= 0),
  updated_at timestamptz not null default now()
);
insert into public.factory_counters(counter_name,last_number)
values ('employee_code',0) on conflict (counter_name) do nothing;

create table if not exists public.factory_import_rows (
  id uuid primary key default gen_random_uuid(),
  import_batch_id uuid not null references public.factory_import_batches(id) on delete restrict,
  source_sheet text not null,
  source_row integer not null,
  source_raw_text text not null,
  employee_id uuid references public.factory_employees(id) on delete restrict,
  decision text not null default 'imported' check (decision in ('imported','same_person','different_person','vacancy','skipped')),
  created_at timestamptz not null default now(),
  unique(import_batch_id, source_sheet, source_row)
);

create table if not exists public.factory_machine_status_history (
  id uuid primary key default gen_random_uuid(),
  machine_id uuid not null references public.factory_machines(id) on delete restrict,
  status text not null check (status in ('running','idle','under_maintenance','breakdown','not_operational','not_specified')),
  from_at timestamptz not null default now(),
  to_at timestamptz,
  changed_by uuid references auth.users(id) on delete set null,
  reason text,
  created_at timestamptz not null default now(),
  check (to_at is null or to_at > from_at)
);

create table if not exists public.factory_audit_log (
  id uuid primary key default gen_random_uuid(),
  table_name text not null,
  record_id text not null,
  action text not null check (action in ('insert','update','void')),
  old_row jsonb,
  new_row jsonb,
  changed_fields text[] not null default '{}',
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now(),
  reason text,
  request_id text
);

create index if not exists factory_employees_department_active_idx on public.factory_employees(department_id,active,full_name);
create index if not exists factory_machines_department_active_idx on public.factory_machines(department_id,active,machine_no);
create index if not exists factory_user_departments_department_idx on public.factory_user_departments(department_id,user_id);
create index if not exists factory_import_rows_employee_idx on public.factory_import_rows(employee_id);
create index if not exists factory_machine_status_history_machine_time_idx on public.factory_machine_status_history(machine_id,from_at desc);

-- First shift 06:00–18:00; second shift 18:00–06:00. No grace, break,
-- regular-hours, or overtime values are invented. These are editable rows.
insert into public.factory_shifts(code,name,start_time,end_time,crosses_midnight)
values ('FIRST','First Shift','06:00','18:00',false), ('SECOND','Second Shift','18:00','06:00',true)
on conflict (code) do nothing;

-- Editable initial designation map; administrators can change it after setup.
insert into public.factory_designation_role_mappings(designation_normalized,designation,primary_role) values
 ('operator','Operator','operator'),('senior operator','Senior Operator','operator'),
 ('helper','Helper','helper'),('cutter man','Cutter Man','other'),
 ('supervisor','Supervisor','supervisor'),('packing staff','Packing Staff','staff'),
 ('loading staff','Loading Staff','staff'),('incharge','Incharge','supervisor'),
 ('manager','Manager','supervisor'),('accountant','Accountant','staff')
on conflict (designation_normalized) do nothing;

create or replace function public.factory_is_admin(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.factory_user_roles r where r.user_id=p_user_id and r.role='admin' and r.active)
$$;
create or replace function public.factory_has_role(p_user_id uuid,p_role text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.factory_user_roles r where r.user_id=p_user_id and r.role=p_role and r.active)
$$;
create or replace function public.factory_can_access_department(p_user_id uuid,p_department_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.factory_is_admin(p_user_id) or exists(
    select 1 from public.factory_user_departments d where d.user_id=p_user_id and d.department_id=p_department_id
  )
$$;
revoke all on function public.factory_is_admin(uuid) from public,anon,authenticated;
revoke all on function public.factory_has_role(uuid,text) from public,anon,authenticated;
revoke all on function public.factory_can_access_department(uuid,uuid) from public,anon,authenticated;
grant execute on function public.factory_is_admin(uuid),public.factory_has_role(uuid,text),public.factory_can_access_department(uuid,uuid) to service_role;

create or replace function public.factory_next_employee_code()
returns text language plpgsql security definer set search_path = '' as $$
declare n bigint;
begin
  insert into public.factory_counters as fc(counter_name,last_number) values ('employee_code',1)
  on conflict (counter_name) do update set last_number=fc.last_number+1,updated_at=now()
  returning last_number into n;
  return 'SEPL-E' || lpad(n::text,4,'0');
end;
$$;
revoke all on function public.factory_next_employee_code() from public,anon,authenticated;
grant execute on function public.factory_next_employee_code() to service_role;

create or replace function public.factory_create_employee(p_actor_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare dept_id uuid; role_value text; code text; result_row public.factory_employees;
begin
  if p_actor_id is null or not (public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'hr_attendance')) then
    raise exception 'Factory admin or HR attendance access is required';
  end if;
  dept_id := (p_data->>'department_id')::uuid;
  if not public.factory_can_access_department(p_actor_id,dept_id) then raise exception 'Department access is required'; end if;
  if nullif(trim(p_data->>'full_name'),'') is null or nullif(trim(p_data->>'normalized_name'),'') is null then raise exception 'Employee name is required'; end if;
  if public.factory_is_admin(p_actor_id) then perform set_config('app.factory_actor_id',p_actor_id::text,true); end if;
  if nullif(p_data->>'primary_role','') is not null then role_value := p_data->>'primary_role';
  else select primary_role into role_value from public.factory_designation_role_mappings where designation_normalized=lower(trim(coalesce(p_data->>'designation',''))) and active; end if;
  if role_value is null or role_value not in ('operator','helper','supervisor','staff','other') then raise exception 'Select a valid mapped employee role'; end if;
  if coalesce(p_data->>'employment_status','unspecified') not in ('permanent','temporary','contract','unspecified') then raise exception 'Select a valid employment status'; end if;
  code := public.factory_next_employee_code();
  insert into public.factory_employees(employee_code,full_name,normalized_name,department_id,designation,primary_role,employment_status,phone,email,date_of_joining,notes,created_by,updated_by)
    values(code,trim(p_data->>'full_name'),p_data->>'normalized_name',dept_id,coalesce(p_data->>'designation',''),role_value,coalesce(p_data->>'employment_status','unspecified'),nullif(p_data->>'phone',''),nullif(p_data->>'email',''),nullif(p_data->>'date_of_joining','')::date,nullif(p_data->>'notes',''),p_actor_id,p_actor_id)
    returning * into result_row;
  return to_jsonb(result_row);
end;
$$;
revoke all on function public.factory_create_employee(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.factory_create_employee(uuid,jsonb) to service_role;

create or replace function public.factory_audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare oldj jsonb; newj jsonb; rid text; changed text[];
begin
  if tg_op='DELETE' then raise exception 'Factory records cannot be hard-deleted; deactivate or void with a reason.'; end if;
  oldj := case when tg_op='UPDATE' then to_jsonb(old) else null end;
  newj := to_jsonb(new);
  rid := coalesce(newj->>'id',newj->>'user_id',newj->>'counter_name','unknown');
  if tg_op='UPDATE' then
    select coalesce(array_agg(k),'{}') into changed from jsonb_each(newj) e(k,v)
      where oldj->k is distinct from v;
  else changed := array(select jsonb_object_keys(newj)); end if;
  insert into public.factory_audit_log(table_name,record_id,action,old_row,new_row,changed_fields,changed_by,reason,request_id)
  values (tg_table_name,rid,lower(tg_op),oldj,newj,changed,
    coalesce(nullif(current_setting('app.factory_actor_id',true),''),nullif(current_setting('request.jwt.claim.sub',true),''),nullif(newj->>'updated_by',''),nullif(newj->>'created_by',''),nullif(newj->>'granted_by',''),nullif(newj->>'committed_by',''))::uuid,
    nullif(current_setting('app.change_reason',true),''),nullif(current_setting('app.request_id',true),''));
  return new;
end;
$$;
revoke all on function public.factory_audit_row() from public,anon,authenticated;
grant execute on function public.factory_audit_row() to service_role;

create or replace function public.factory_reject_mutation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'Factory history and audit records are append-only.';
end;
$$;
revoke all on function public.factory_reject_mutation() from public,anon,authenticated;
grant execute on function public.factory_reject_mutation() to service_role;

create or replace function public.factory_record_machine_status()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='INSERT' or new.operational_status is distinct from old.operational_status then
    insert into public.factory_machine_status_history(machine_id,status,from_at,changed_by,reason)
      values(new.id,new.operational_status,now(),coalesce(new.updated_by,new.created_by,nullif(current_setting('app.factory_actor_id',true),'')::uuid),new.maintenance_notes);
  end if;
  return new;
end;
$$;
revoke all on function public.factory_record_machine_status() from public,anon,authenticated;
grant execute on function public.factory_record_machine_status() to service_role;

do $$
declare t text;
begin
  foreach t in array array['factory_departments','factory_import_batches','factory_shifts','factory_shift_overtime_rules',
    'factory_machines','factory_employees','factory_user_roles','factory_user_departments',
    'factory_designation_role_mappings','factory_counters','factory_import_rows',
    'factory_machine_status_history','factory_audit_log'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select,insert,update,delete on public.%I to service_role',t);
  end loop;
end $$;

drop trigger if exists factory_audit_log_append_only on public.factory_audit_log;
create trigger factory_audit_log_append_only before update or delete on public.factory_audit_log
for each row execute function public.factory_reject_mutation();
drop trigger if exists factory_machine_status_history_append_only on public.factory_machine_status_history;
create trigger factory_machine_status_history_append_only before update or delete on public.factory_machine_status_history
for each row execute function public.factory_reject_mutation();
drop trigger if exists factory_import_rows_append_only on public.factory_import_rows;
create trigger factory_import_rows_append_only before update or delete on public.factory_import_rows
for each row execute function public.factory_reject_mutation();
drop trigger if exists factory_machines_status_history on public.factory_machines;
create trigger factory_machines_status_history after insert or update of operational_status on public.factory_machines
for each row execute function public.factory_record_machine_status();

-- No policies are created: direct Supabase client access is default-deny.
do $$
declare t text;
begin
  foreach t in array array['factory_departments','factory_shifts','factory_shift_overtime_rules','factory_machines',
    'factory_employees','factory_user_roles','factory_user_departments','factory_designation_role_mappings',
    'factory_counters','factory_import_batches','factory_import_rows','factory_machine_status_history'] loop
    execute format('drop trigger if exists %I on public.%I',t || '_audit',t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.factory_audit_row()',t || '_audit',t);
  end loop;
end $$;

create or replace function public.factory_commit_workbook_import(p_actor_id uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  h text := p_payload->>'file_hash'; batch_id uuid; d jsonb; m jsonb; e jsonb; r jsonb;
  dept_id uuid; employee_id uuid; role_value text; emp_code text; canonical_name text;
begin
  if p_actor_id is null or not public.factory_is_admin(p_actor_id) then raise exception 'Factory administrator access required'; end if;
  perform set_config('app.factory_actor_id',p_actor_id::text,true);
  if h !~ '^[a-f0-9]{64}$' then raise exception 'Invalid workbook file hash'; end if;
  select id into batch_id from public.factory_import_batches where file_hash=h;
  if batch_id is not null then return jsonb_build_object('import_batch_id',batch_id,'already_imported',true); end if;
  insert into public.factory_import_batches(file_hash,source_name,counts,decisions,committed_by)
    values(h,left(coalesce(p_payload->>'source_name','workbook'),240),coalesce(p_payload->'counts','{}'),coalesce(p_payload->'decisions','{}'),p_actor_id)
    returning id into batch_id;

  for d in select value from jsonb_array_elements(coalesce(p_payload->'departments','[]')) loop
    insert into public.factory_departments(code,name,sort_order,created_by,updated_by)
    values(upper(d->>'code'),d->>'name',coalesce((d->>'sort_order')::int,0),p_actor_id,p_actor_id)
    on conflict(code) do update set name=excluded.name,updated_at=now(),updated_by=p_actor_id;
  end loop;

  for m in select value from jsonb_array_elements(coalesce(p_payload->'machines','[]')) loop
    select id into dept_id from public.factory_departments where code=upper(m->>'department_code');
    if dept_id is null then raise exception 'Workbook machine references an unknown department'; end if;
    insert into public.factory_machines(department_id,machine_no,name,machine_type,capacity,capacity_unit,kind,operational_status,maintenance_notes,source_sheet,source_row,source_raw_text,created_by,updated_by)
    values(dept_id,m->>'machine_no',coalesce(nullif(m->>'name',''),m->>'machine_no'),nullif(m->>'machine_type',''),nullif(m->>'capacity','')::numeric,nullif(m->>'capacity_unit',''),coalesce(m->>'kind','machine'),coalesce(m->>'operational_status','running'),nullif(m->>'maintenance_notes',''),m->>'source_sheet',nullif(m->>'source_row','')::int,m->>'source_raw_text',p_actor_id,p_actor_id)
    on conflict(department_id,machine_no) do update set name=excluded.name,machine_type=excluded.machine_type,capacity=excluded.capacity,capacity_unit=excluded.capacity_unit,kind=excluded.kind,operational_status=excluded.operational_status,maintenance_notes=excluded.maintenance_notes,source_sheet=excluded.source_sheet,source_row=excluded.source_row,source_raw_text=excluded.source_raw_text,updated_at=now(),updated_by=p_actor_id;
  end loop;

  for e in select value from jsonb_array_elements(coalesce(p_payload->'employees','[]')) loop
    select id into dept_id from public.factory_departments where code=upper(e->>'department_code');
    if dept_id is null then raise exception 'Workbook employee references an unknown department'; end if;
    select primary_role into role_value from public.factory_designation_role_mappings
      where designation_normalized=lower(trim(coalesce(e->>'designation',''))) and active;
    if role_value is null then raise exception 'Missing editable role mapping for designation: %',e->>'designation'; end if;
    if nullif(e->>'existing_employee_id','') is not null then
      select f.id into employee_id from public.factory_employees f where f.id=(e->>'existing_employee_id')::uuid;
      if employee_id is null then raise exception 'Selected existing employee no longer exists'; end if;
    else
      emp_code := public.factory_next_employee_code();
      insert into public.factory_employees(employee_code,full_name,normalized_name,department_id,designation,primary_role,employment_status,active,import_batch_id,source_sheet,source_row,source_raw_text,source_assignment_note,created_by,updated_by)
      values(emp_code,trim(e->>'full_name'),e->>'normalized_name',dept_id,coalesce(e->>'designation',''),role_value,coalesce(e->>'employment_status','unspecified'),true,batch_id,e->>'source_sheet',(e->>'source_row')::int,e->>'source_raw_text',e->>'source_assignment_note',p_actor_id,p_actor_id)
      returning id into employee_id;
    end if;
    e := jsonb_set(e,'{resolved_employee_id}',to_jsonb(employee_id),true);
    -- Save resolved source rows after each canonical employee.
    insert into public.factory_import_rows(import_batch_id,source_sheet,source_row,source_raw_text,employee_id,decision)
    values(batch_id,e->>'source_sheet',(e->>'source_row')::int,coalesce(e->>'source_raw_text',''),employee_id,coalesce(e->>'decision','imported'))
    on conflict(import_batch_id,source_sheet,source_row) do nothing;
  end loop;

  for r in select value from jsonb_array_elements(coalesce(p_payload->'import_rows','[]')) loop
    if exists(select 1 from public.factory_import_rows where import_batch_id=batch_id and source_sheet=r->>'source_sheet' and source_row=(r->>'source_row')::int) then continue; end if;
    employee_id := null;
    if nullif(r->>'canonical_source_sheet','') is not null then
      select ir.employee_id into employee_id from public.factory_import_rows ir where ir.import_batch_id=batch_id and ir.source_sheet=r->>'canonical_source_sheet' and ir.source_row=(r->>'canonical_source_row')::int;
    end if;
    insert into public.factory_import_rows(import_batch_id,source_sheet,source_row,source_raw_text,employee_id,decision)
      values(batch_id,r->>'source_sheet',(r->>'source_row')::int,coalesce(r->>'source_raw_text',''),employee_id,coalesce(r->>'decision','skipped'));
  end loop;
  return jsonb_build_object('import_batch_id',batch_id,'already_imported',false,'employee_count',jsonb_array_length(coalesce(p_payload->'employees','[]')));
end;
$$;
revoke all on function public.factory_commit_workbook_import(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.factory_commit_workbook_import(uuid,jsonb) to service_role;

create or replace function public.factory_set_user_access(p_actor_id uuid,p_target_user_id uuid,p_roles text[],p_department_ids uuid[],p_can_manage_admin boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare role_name text; department_uuid uuid;
begin
  if p_actor_id is null or not public.factory_is_admin(p_actor_id) then raise exception 'Factory administrator access required'; end if;
  if coalesce('admin'=any(p_roles),false) and not p_can_manage_admin then raise exception 'Only a portal super-admin may grant the factory admin role'; end if;
  perform set_config('app.factory_actor_id',p_actor_id::text,true);
  update public.factory_user_roles set active=false,updated_by=p_actor_id,updated_at=now()
    where user_id=p_target_user_id and active and not (role=any(coalesce(p_roles,'{}'::text[])));
  foreach role_name in array coalesce(p_roles,'{}'::text[]) loop
    if role_name not in ('admin','supervisor','production_staff','hr_attendance','viewer') then raise exception 'Invalid factory role'; end if;
    insert into public.factory_user_roles(user_id,role,active,granted_by,updated_by)
      values(p_target_user_id,role_name,true,p_actor_id,p_actor_id)
      on conflict(user_id,role) do update set active=true,granted_by=p_actor_id,updated_by=p_actor_id,updated_at=now();
  end loop;
  update public.factory_user_departments set active=false,updated_by=p_actor_id
    where user_id=p_target_user_id and active and not (department_id=any(coalesce(p_department_ids,'{}'::uuid[])));
  foreach department_uuid in array coalesce(p_department_ids,'{}'::uuid[]) loop
    if not exists(select 1 from public.factory_departments where id=department_uuid) then raise exception 'Department does not exist'; end if;
    insert into public.factory_user_departments(user_id,department_id,active,granted_by,updated_by)
      values(p_target_user_id,department_uuid,true,p_actor_id,p_actor_id)
      on conflict(user_id,department_id) do update set active=true,granted_by=p_actor_id,updated_by=p_actor_id;
  end loop;
end;
$$;
revoke all on function public.factory_set_user_access(uuid,uuid,text[],uuid[],boolean) from public,anon,authenticated;
grant execute on function public.factory_set_user_access(uuid,uuid,text[],uuid[],boolean) to service_role;

-- Verification after execution:
-- select extname from pg_extension where extname='btree_gist';
-- select tablename, policyname from pg_policies where schemaname='public' and tablename like 'factory_%'; -- expect 0 rows
-- select code,name,start_time,end_time,crosses_midnight,grace_minutes,break_minutes,regular_minutes from public.factory_shifts order by code;
-- select count(*) from information_schema.tables where table_schema='public' and table_name like 'factory_%';
