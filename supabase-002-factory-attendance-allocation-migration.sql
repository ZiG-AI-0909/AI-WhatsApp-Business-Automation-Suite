-- Factory ERP Phase 4: generic attendance and machine allocation.
-- Run after supabase-001-factory-access-and-masters-migration.sql.
-- Service-role backend only; no anon/authenticated policies are created.

create extension if not exists btree_gist;

-- Phase 2 can_access helper must honor revoked/inactive department grants too.
create or replace function public.factory_can_access_department(p_user_id uuid,p_department_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.factory_is_admin(p_user_id) or exists(
    select 1 from public.factory_user_departments d where d.user_id=p_user_id and d.department_id=p_department_id and d.active
  )
$$;
revoke all on function public.factory_can_access_department(uuid,uuid) from public,anon,authenticated;
grant execute on function public.factory_can_access_department(uuid,uuid) to service_role;

create table if not exists public.factory_attendance_punches (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.factory_employees(id) on delete restrict,
  punched_at timestamptz not null,
  direction text not null check (direction in ('in','out')),
  source text not null check (length(trim(source)) between 1 and 80),
  source_event_id text,
  event_key text not null unique check (event_key ~ '^[a-f0-9]{64}$'),
  raw jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique(employee_id,punched_at,direction,source)
);

create table if not exists public.factory_attendance (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.factory_employees(id) on delete restrict,
  department_id uuid not null references public.factory_departments(id) on delete restrict,
  shift_id uuid not null references public.factory_shifts(id) on delete restrict,
  shift_date date not null,
  first_in_at timestamptz,
  last_out_at timestamptz,
  worked_minutes integer,
  attendance_status text not null check (attendance_status in ('present','complete','missed_punch','absent')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(employee_id,shift_id,shift_date),
  check (worked_minutes is null or worked_minutes >= 0),
  check (last_out_at is null or first_in_at is null or last_out_at >= first_in_at)
);

create table if not exists public.factory_machine_allocations (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.factory_employees(id) on delete restrict,
  machine_id uuid references public.factory_machines(id) on delete restrict,
  work_area_id uuid references public.factory_machines(id) on delete restrict,
  department_id uuid not null references public.factory_departments(id) on delete restrict,
  shift_id uuid not null references public.factory_shifts(id) on delete restrict,
  shift_date date not null,
  assigned_role text not null check (assigned_role in ('operator','helper')),
  start_at timestamptz not null,
  end_at timestamptz,
  supervisor_id uuid not null references auth.users(id) on delete restrict,
  reason text,
  override_reason text,
  voided_at timestamptz,
  voided_by uuid references auth.users(id) on delete set null,
  void_reason text,
  updated_by uuid references auth.users(id) on delete set null,
  idempotency_key text,
  created_at timestamptz not null default now(),
  check ((machine_id is not null)::int + (work_area_id is not null)::int = 1),
  check (end_at is null or end_at > start_at),
  check ((voided_at is null and voided_by is null and void_reason is null) or (voided_at is not null and void_reason is not null))
);

create unique index if not exists factory_allocations_idempotency_idx on public.factory_machine_allocations(supervisor_id,idempotency_key) where idempotency_key is not null;
create index if not exists factory_allocations_shift_idx on public.factory_machine_allocations(department_id,shift_id,shift_date,start_at) where voided_at is null;
do $$ begin
  if not exists(select 1 from pg_constraint where conname='factory_allocations_employee_no_overlap') then
    alter table public.factory_machine_allocations add constraint factory_allocations_employee_no_overlap
      exclude using gist (employee_id with =, tstzrange(start_at,coalesce(end_at,'infinity'::timestamptz),'[)') with &&)
      where (voided_at is null);
  end if;
end $$;
-- Recreate idempotently: only physical machine targets allow one overlapping operator.
-- Work areas are team assignments and may have multiple operators/helpers together.
alter table public.factory_machine_allocations drop constraint if exists factory_allocations_machine_one_operator;
alter table public.factory_machine_allocations add constraint factory_allocations_machine_one_operator
  exclude using gist (machine_id with =, tstzrange(start_at,coalesce(end_at,'infinity'::timestamptz),'[)') with &&)
  where (voided_at is null and assigned_role='operator' and machine_id is not null);

create table if not exists public.factory_allocation_events (
  id uuid primary key default gen_random_uuid(),
  allocation_id uuid references public.factory_machine_allocations(id) on delete restrict,
  employee_id uuid not null references public.factory_employees(id) on delete restrict,
  event_type text not null check(event_type in ('assigned','transferred','ended','overridden','voided','auto_closed')),
  occurred_at timestamptz not null default now(),
  previous_machine_id uuid references public.factory_machines(id) on delete restrict,
  new_machine_id uuid references public.factory_machines(id) on delete restrict,
  reason text,
  user_id uuid references auth.users(id) on delete set null,
  idempotency_key text unique,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.factory_attendance_imports (
  id uuid primary key default gen_random_uuid(),
  import_key text not null unique check(import_key ~ '^[a-f0-9]{64}$'),
  source text not null,
  row_count integer not null default 0,
  imported_count integer not null default 0,
  skipped_count integer not null default 0,
  imported_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.factory_settings (
  setting_key text primary key,
  setting_value jsonb not null,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.factory_settings(setting_key,setting_value) values ('missed_punch_cutoff_minutes','60'::jsonb)
on conflict(setting_key) do nothing;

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
    case when tg_table_name='factory_machine_allocations' and tg_op='UPDATE' then nullif(newj->>'updated_by','')::uuid else coalesce(nullif(current_setting('app.factory_actor_id',true),''),nullif(current_setting('request.jwt.claim.sub',true),''),nullif(newj->>'updated_by',''),nullif(newj->>'created_by',''),nullif(newj->>'granted_by',''),nullif(newj->>'committed_by',''),nullif(newj->>'supervisor_id',''),nullif(newj->>'user_id',''),nullif(newj->>'voided_by',''))::uuid end,
    now(),coalesce(nullif(current_setting('app.change_reason',true),''),nullif(newj->>'reason',''),nullif(newj->>'void_reason','')),nullif(current_setting('app.request_id',true),''));
  return new;
end;
$$;
revoke all on function public.factory_audit_row() from public,anon,authenticated;
grant execute on function public.factory_audit_row() to service_role;

-- All history is retained. Even service-role clients cannot mutate/delete punches or events.
create or replace function public.factory_phase4_append_only()
returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'Factory attendance and event history is append-only.'; end $$;
revoke all on function public.factory_phase4_append_only() from public,anon,authenticated;
grant execute on function public.factory_phase4_append_only() to service_role;

create or replace function public.factory_phase4_no_delete()
returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'Factory operational records cannot be hard-deleted.'; end $$;
revoke all on function public.factory_phase4_no_delete() from public,anon,authenticated;
grant execute on function public.factory_phase4_no_delete() to service_role;

drop trigger if exists factory_punches_append_only on public.factory_attendance_punches;
create trigger factory_punches_append_only before update or delete on public.factory_attendance_punches for each row execute function public.factory_phase4_append_only();
drop trigger if exists factory_allocation_events_append_only on public.factory_allocation_events;
create trigger factory_allocation_events_append_only before update or delete on public.factory_allocation_events for each row execute function public.factory_phase4_append_only();
drop trigger if exists factory_machine_allocations_no_delete on public.factory_machine_allocations;
create trigger factory_machine_allocations_no_delete before delete on public.factory_machine_allocations for each row execute function public.factory_phase4_append_only();
drop trigger if exists factory_attendance_no_delete on public.factory_attendance;
create trigger factory_attendance_no_delete before delete on public.factory_attendance for each row execute function public.factory_phase4_no_delete();
drop trigger if exists factory_attendance_imports_no_delete on public.factory_attendance_imports;
create trigger factory_attendance_imports_no_delete before delete on public.factory_attendance_imports for each row execute function public.factory_phase4_no_delete();
drop trigger if exists factory_settings_no_delete on public.factory_settings;
create trigger factory_settings_no_delete before delete on public.factory_settings for each row execute function public.factory_phase4_no_delete();

create or replace function public.factory_import_attendance(p_actor_id uuid,p_import_key text,p_source text,p_records jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare record_row jsonb; employee_row public.factory_employees; punch_time timestamptz; dir text; key text; punch_inserted boolean; inserted_count int:=0; skipped_count int:=0; import_id uuid; shift_row public.factory_shifts; day_value date; local_time time; shift_start timestamptz; shift_end timestamptz; att_id uuid; first_punch timestamptz; last_punch timestamptz; punch_count int; cutoff_minutes int;
begin
  if p_actor_id is null or not (public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'hr_attendance')) then raise exception 'Factory admin or HR attendance access required'; end if;
  perform set_config('app.factory_actor_id',p_actor_id::text,true);
  perform set_config('app.change_reason','Attendance import source: '||left(p_source,80),true);
  if p_import_key !~ '^[a-f0-9]{64}$' then raise exception 'Invalid attendance import key'; end if;
  select id into import_id from public.factory_attendance_imports where import_key=p_import_key;
  if import_id is not null then return jsonb_build_object('already_imported',true,'import_id',import_id); end if;
  insert into public.factory_attendance_imports(import_key,source,row_count,imported_by) values(p_import_key,left(p_source,80),jsonb_array_length(p_records),p_actor_id)
    on conflict(import_key) do nothing returning id into import_id;
  if import_id is null then select id into import_id from public.factory_attendance_imports where import_key=p_import_key; return jsonb_build_object('already_imported',true,'import_id',import_id); end if;
  for record_row in select value from jsonb_array_elements(p_records) loop
    select * into employee_row from public.factory_employees where id=(record_row->>'employee_id')::uuid and active;
    if employee_row.id is null then raise exception 'An employee is missing or inactive'; end if;
    if not public.factory_is_admin(p_actor_id) and not public.factory_can_access_department(p_actor_id,employee_row.department_id) then raise exception 'Department access required for every imported employee'; end if;
    punch_time:=(record_row->>'punched_at')::timestamptz; dir:=record_row->>'direction'; key:=record_row->>'event_key';
    if dir not in ('in','out') or key is null or key !~ '^[a-f0-9]{64}$' then raise exception 'Invalid punch record'; end if;
    insert into public.factory_attendance_punches(employee_id,punched_at,direction,source,source_event_id,event_key,raw,created_by)
    values(employee_row.id,punch_time,dir,left(p_source,80),nullif(record_row->>'source_event_id',''),key,coalesce(record_row->'raw','{}'),p_actor_id)
    on conflict do nothing;
    punch_inserted:=found;
    if found then inserted_count:=inserted_count+1; else skipped_count:=skipped_count+1; end if;
    -- A shift starts at 06:00 or 18:00 local IST. Punches before 06:00 belong to the prior day's second shift.
    local_time:=punch_time at time zone 'Asia/Kolkata'; day_value:=(punch_time at time zone 'Asia/Kolkata')::date;
    shift_row:=null;
    if dir='out' then
      select coalesce((setting_value#>>'{}')::int,60) into cutoff_minutes from public.factory_settings where setting_key='missed_punch_cutoff_minutes';
      select s.* into shift_row from public.factory_attendance a join public.factory_shifts s on s.id=a.shift_id
        where a.employee_id=employee_row.id and a.first_in_at<=punch_time and a.last_out_at is null
          and punch_time<=(((a.shift_date+case when s.crosses_midnight then 1 else 0 end)+s.end_time) at time zone 'Asia/Kolkata')+make_interval(mins=>coalesce(cutoff_minutes,60))
        order by a.first_in_at desc limit 1;
      if shift_row.id is not null then
        select a.shift_date into day_value from public.factory_attendance a where a.employee_id=employee_row.id and a.shift_id=shift_row.id and a.first_in_at<=punch_time and a.last_out_at is null
          and punch_time<=(((a.shift_date+case when shift_row.crosses_midnight then 1 else 0 end)+shift_row.end_time) at time zone 'Asia/Kolkata')+make_interval(mins=>coalesce(cutoff_minutes,60))
          order by a.first_in_at desc limit 1;
      end if;
    end if;
    if shift_row.id is null and local_time >= time '06:00' and local_time < time '18:00' then
      select * into shift_row from public.factory_shifts where code='FIRST';
    elsif shift_row.id is null then
      select * into shift_row from public.factory_shifts where code='SECOND'; if local_time < time '06:00' then day_value:=day_value-1; end if;
    end if;
    shift_start:=(day_value+shift_row.start_time) at time zone 'Asia/Kolkata';
    shift_end:=((day_value+case when shift_row.crosses_midnight then 1 else 0 end)+shift_row.end_time) at time zone 'Asia/Kolkata';
    if shift_row.id is null then raise exception 'Initial First and Second factory shifts must be configured'; end if;
    select min(punched_at) filter(where direction='in'),count(*) filter(where direction='in') into first_punch,punch_count
      from public.factory_attendance_punches where employee_id=employee_row.id and punched_at>=shift_start and ((direction='in' and punched_at<shift_end) or (direction='out' and punched_at<=shift_end+make_interval(mins=>coalesce(cutoff_minutes,60))));
    select max(punched_at) into last_punch from public.factory_attendance_punches where employee_id=employee_row.id and direction='out' and punched_at>=first_punch and punched_at<=shift_end+make_interval(mins=>coalesce(cutoff_minutes,60));
    if punch_count>0 then
      insert into public.factory_attendance(employee_id,department_id,shift_id,shift_date,first_in_at,last_out_at,worked_minutes,attendance_status)
      values(employee_row.id,employee_row.department_id,shift_row.id,day_value,first_punch,last_punch,case when last_punch is null then null else floor(extract(epoch from(last_punch-first_punch))/60)::int end,case when last_punch is null then 'missed_punch' else 'complete' end)
      on conflict(employee_id,shift_id,shift_date) do update set first_in_at=excluded.first_in_at,last_out_at=excluded.last_out_at,worked_minutes=excluded.worked_minutes,attendance_status=excluded.attendance_status,updated_at=now()
      returning id into att_id;
    end if;
    if dir='out' and punch_inserted then perform public.factory_close_allocations(employee_row.id,punch_time,p_actor_id,'Attendance out punch'); end if;
  end loop;
  update public.factory_attendance_imports set imported_count=inserted_count,skipped_count=skipped_count where id=import_id;
  return jsonb_build_object('already_imported',false,'import_id',import_id,'imported_count',inserted_count,'skipped_count',skipped_count);
end $$;
revoke all on function public.factory_import_attendance(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.factory_import_attendance(uuid,text,text,jsonb) to service_role;

create or replace function public.factory_allocate(p_actor_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare emp public.factory_employees; mach public.factory_machines; alloc public.factory_machine_allocations; start_time timestamptz:=(p_data->>'start_at')::timestamptz; key text:=p_data->>'idempotency_key';
begin
  if p_actor_id is null or not (public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'supervisor')) then raise exception 'Factory supervisor access required'; end if;
  perform set_config('app.factory_actor_id',p_actor_id::text,true);
  perform set_config('app.change_reason',coalesce(nullif(trim(p_data->>'override_reason'),''),nullif(trim(p_data->>'reason'),''),'Machine assignment'),true);
  select * into alloc from public.factory_machine_allocations where supervisor_id=p_actor_id and idempotency_key=key;
  if alloc.id is not null then return to_jsonb(alloc); end if;
  select * into emp from public.factory_employees where id=(p_data->>'employee_id')::uuid and active for update;
  if emp.id is null then raise exception 'Employee not found or inactive'; end if;
  select * into alloc from public.factory_machine_allocations where supervisor_id=p_actor_id and idempotency_key=key;
  if alloc.id is not null then return to_jsonb(alloc); end if;
  if not public.factory_is_admin(p_actor_id) and not public.factory_can_access_department(p_actor_id,emp.department_id) then raise exception 'Employee department access required'; end if;
  if emp.department_id<>(p_data->>'department_id')::uuid then raise exception 'Employee must be assigned within their department'; end if;
  if emp.primary_role<>p_data->>'assigned_role' then raise exception 'Employee primary role must match operator or helper allocation'; end if;
  if not public.factory_is_admin(p_actor_id) and not public.factory_can_access_department(p_actor_id,(p_data->>'department_id')::uuid) then raise exception 'Department access required'; end if;
  if not exists(select 1 from public.factory_attendance a where a.employee_id=emp.id and a.shift_id=(p_data->>'shift_id')::uuid and a.shift_date=(p_data->>'shift_date')::date and a.first_in_at<=start_time and (a.last_out_at is null or a.last_out_at>start_time)) and nullif(trim(p_data->>'override_reason'),'') is null then raise exception 'Employee is not present; an override reason is required'; end if;
  if p_data->>'machine_id' is not null then select * into mach from public.factory_machines where id=(p_data->>'machine_id')::uuid and active; else select * into mach from public.factory_machines where id=(p_data->>'work_area_id')::uuid and active; end if;
  if mach.id is null or mach.department_id<>(p_data->>'department_id')::uuid then raise exception 'Select an active machine or work area in this department'; end if;
  if (p_data->>'machine_id' is not null and mach.kind<>'machine') or (p_data->>'work_area_id' is not null and mach.kind<>'work_area') then raise exception 'Destination type must match the selected machine or work area'; end if;
  if mach.operational_status in ('under_maintenance','breakdown') and nullif(trim(p_data->>'override_reason'),'') is null then raise exception 'Maintenance or breakdown override reason is required'; end if;
  insert into public.factory_machine_allocations(employee_id,machine_id,work_area_id,department_id,shift_id,shift_date,assigned_role,start_at,end_at,supervisor_id,reason,override_reason,idempotency_key)
    values(emp.id,nullif(p_data->>'machine_id','')::uuid,nullif(p_data->>'work_area_id','')::uuid,emp.department_id,(p_data->>'shift_id')::uuid,(p_data->>'shift_date')::date,p_data->>'assigned_role',start_time,nullif(p_data->>'end_at','')::timestamptz,p_actor_id,nullif(trim(p_data->>'reason'),''),nullif(trim(p_data->>'override_reason'),''),key) returning * into alloc;
  insert into public.factory_allocation_events(allocation_id,employee_id,event_type,occurred_at,new_machine_id,reason,user_id,idempotency_key,payload)
  values(alloc.id,emp.id,case when alloc.override_reason is null then 'assigned' else 'overridden' end,start_time,coalesce(alloc.machine_id,alloc.work_area_id),alloc.reason,p_actor_id,key,jsonb_build_object('role',alloc.assigned_role));
  return to_jsonb(alloc);
end $$;
revoke all on function public.factory_allocate(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.factory_allocate(uuid,jsonb) to service_role;

create or replace function public.factory_transfer(p_actor_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare emp public.factory_employees; old public.factory_machine_allocations; newrow public.factory_machine_allocations; mach public.factory_machines; at_time timestamptz:=(p_data->>'transfer_at')::timestamptz; key text:=p_data->>'idempotency_key'; target jsonb;
begin
  if p_actor_id is null or not (public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'supervisor')) then raise exception 'Factory supervisor access required'; end if;
  perform set_config('app.factory_actor_id',p_actor_id::text,true);
  perform set_config('app.change_reason',p_data->>'reason',true);
  if nullif(trim(p_data->>'reason'),'') is null then raise exception 'Reason is required for a transfer'; end if;
  if nullif(key,'') is null then raise exception 'Transfer idempotency key is required'; end if;
  if exists(select 1 from public.factory_allocation_events where idempotency_key=key) then select to_jsonb(a) into target from public.factory_machine_allocations a where id=(select allocation_id from public.factory_allocation_events where idempotency_key=key); return target; end if;
  select * into emp from public.factory_employees where id=(p_data->>'employee_id')::uuid for update;
  if emp.id is null then raise exception 'Employee not found'; end if;
  if not public.factory_is_admin(p_actor_id) and not public.factory_can_access_department(p_actor_id,emp.department_id) then raise exception 'Department access required'; end if;
  if emp.primary_role<>coalesce(p_data->>'assigned_role',emp.primary_role) then raise exception 'Employee primary role must match their active allocation'; end if;
  select * into old from public.factory_machine_allocations where employee_id=emp.id and voided_at is null and end_at is null and start_at<at_time order by start_at desc limit 1 for update;
  if old.id is null then raise exception 'No active allocation exists to transfer'; end if;
  update public.factory_machine_allocations set end_at=at_time,updated_by=p_actor_id where id=old.id;
  if p_data->>'machine_id' is not null then select * into mach from public.factory_machines where id=(p_data->>'machine_id')::uuid and active;
  else select * into mach from public.factory_machines where id=(p_data->>'work_area_id')::uuid and active; end if;
  if mach.id is null or mach.department_id<>emp.department_id then raise exception 'Select an active destination in the employee department'; end if;
  if (p_data->>'machine_id' is not null and mach.kind<>'machine') or (p_data->>'work_area_id' is not null and mach.kind<>'work_area') then raise exception 'Destination type must match the selected machine or work area'; end if;
  if mach.operational_status in ('under_maintenance','breakdown') and nullif(trim(p_data->>'override_reason'),'') is null then raise exception 'Maintenance or breakdown override reason is required'; end if;
  if not exists(select 1 from public.factory_attendance a where a.employee_id=emp.id and a.shift_id=old.shift_id and a.shift_date=old.shift_date and a.first_in_at<=at_time and (a.last_out_at is null or a.last_out_at>at_time)) and nullif(trim(p_data->>'override_reason'),'') is null then raise exception 'Employee is not present at transfer time; an override reason is required'; end if;
  target:=p_data||jsonb_build_object('department_id',emp.department_id,'assigned_role',old.assigned_role,'start_at',at_time,'reason',p_data->>'reason','idempotency_key',null);
  newrow:=null;
  insert into public.factory_machine_allocations(employee_id,machine_id,work_area_id,department_id,shift_id,shift_date,assigned_role,start_at,supervisor_id,reason,override_reason)
    values(emp.id,nullif(target->>'machine_id','')::uuid,nullif(target->>'work_area_id','')::uuid,emp.department_id,old.shift_id,old.shift_date,old.assigned_role,at_time,p_actor_id,p_data->>'reason',nullif(p_data->>'override_reason','')) returning * into newrow;
  insert into public.factory_allocation_events(allocation_id,employee_id,event_type,occurred_at,previous_machine_id,new_machine_id,reason,user_id,idempotency_key,payload)
    values(newrow.id,emp.id,'transferred',at_time,coalesce(old.machine_id,old.work_area_id),coalesce(newrow.machine_id,newrow.work_area_id),p_data->>'reason',p_actor_id,key,jsonb_build_object('previous_allocation_id',old.id));
  return to_jsonb(newrow);
end $$;
revoke all on function public.factory_transfer(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.factory_transfer(uuid,jsonb) to service_role;

create or replace function public.factory_close_allocations(p_employee_id uuid,p_at timestamptz,p_actor_id uuid,p_reason text default 'attendance out punch')
returns integer language plpgsql security definer set search_path='' as $$
declare row_data public.factory_machine_allocations; employee_row public.factory_employees; count_closed int:=0;
begin
  if p_actor_id is null or not (public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'hr_attendance') or public.factory_has_role(p_actor_id,'supervisor')) then raise exception 'Factory HR or supervisor access required'; end if;
  select * into employee_row from public.factory_employees where id=p_employee_id;
  if employee_row.id is null then raise exception 'Employee not found'; end if;
  if not public.factory_is_admin(p_actor_id) and not public.factory_can_access_department(p_actor_id,employee_row.department_id) then raise exception 'Department access required'; end if;
  if p_actor_id is not null then perform set_config('app.factory_actor_id',p_actor_id::text,true); end if;
  perform set_config('app.change_reason',p_reason,true);
  for row_data in select * from public.factory_machine_allocations where employee_id=p_employee_id and end_at is null and voided_at is null and start_at<p_at for update loop
    update public.factory_machine_allocations set end_at=p_at,updated_by=p_actor_id where id=row_data.id;
    insert into public.factory_allocation_events(allocation_id,employee_id,event_type,occurred_at,previous_machine_id,reason,user_id)
    values(row_data.id,row_data.employee_id,'auto_closed',p_at,coalesce(row_data.machine_id,row_data.work_area_id),p_reason,p_actor_id);
    count_closed:=count_closed+1;
  end loop;
  return count_closed;
end $$;
revoke all on function public.factory_close_allocations(uuid,timestamptz,uuid,text) from public,anon,authenticated;
grant execute on function public.factory_close_allocations(uuid,timestamptz,uuid,text) to service_role;

create or replace function public.factory_close_expired_allocations(p_actor_id uuid,p_now timestamptz default now())
returns integer language plpgsql security definer set search_path='' as $$
declare row_data public.factory_machine_allocations; shift_row public.factory_shifts; close_at timestamptz; count_closed int:=0;
begin
  if p_actor_id is not null and not (public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'admin') or public.factory_has_role(p_actor_id,'supervisor') or public.factory_has_role(p_actor_id,'viewer') or public.factory_has_role(p_actor_id,'production_staff') or public.factory_has_role(p_actor_id,'hr_attendance')) then raise exception 'Factory role required'; end if;
  if p_actor_id is not null then perform set_config('app.factory_actor_id',p_actor_id::text,true); end if;
  perform set_config('app.change_reason','Automatic allocation close at shift end',true);
  for row_data in select a.* from public.factory_machine_allocations a where a.end_at is null and a.voided_at is null and (p_actor_id is null or public.factory_is_admin(p_actor_id) or public.factory_can_access_department(p_actor_id,a.department_id)) for update loop
    select * into shift_row from public.factory_shifts where id=row_data.shift_id;
    close_at:=((row_data.shift_date + case when shift_row.crosses_midnight then 1 else 0 end)+shift_row.end_time) at time zone 'Asia/Kolkata';
    if p_now>=close_at then
      update public.factory_machine_allocations set end_at=close_at,updated_by=p_actor_id where id=row_data.id;
      insert into public.factory_allocation_events(allocation_id,employee_id,event_type,occurred_at,previous_machine_id,reason,user_id)
      values(row_data.id,row_data.employee_id,'auto_closed',close_at,coalesce(row_data.machine_id,row_data.work_area_id),'Shift ended',p_actor_id);
      count_closed:=count_closed+1;
    end if;
  end loop;
  return count_closed;
end $$;
revoke all on function public.factory_close_expired_allocations(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.factory_close_expired_allocations(uuid,timestamptz) to service_role;

do $$ declare t text; begin
  foreach t in array array['factory_attendance_punches','factory_attendance','factory_machine_allocations','factory_allocation_events','factory_attendance_imports','factory_settings'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select,insert,update,delete on public.%I to service_role',t);
  end loop;
end $$;

do $$ declare t text; begin
  foreach t in array array['factory_attendance_punches','factory_attendance','factory_machine_allocations','factory_allocation_events','factory_attendance_imports','factory_settings'] loop
    execute format('drop trigger if exists %I on public.%I',t || '_phase4_audit',t);
    execute format('create trigger %I after insert or update on public.%I for each row execute function public.factory_audit_row()',t || '_phase4_audit',t);
  end loop;
end $$;

-- Verification: zero direct policies; one btree_gist exclusion constraint; default cutoff 60.
-- select tablename,policyname from pg_policies where schemaname='public' and tablename like 'factory_%';
-- select conname,contype from pg_constraint where conname='factory_allocations_employee_no_overlap';
-- select setting_key,setting_value from public.factory_settings;
