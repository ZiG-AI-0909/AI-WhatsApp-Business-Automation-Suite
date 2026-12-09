-- Factory ERP Phase 5: paper production sheets, review, confirmation and audit.
-- Run after supabase-001 and supabase-002. Service-role backend only.

create table if not exists public.factory_production_sheets (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references public.factory_departments(id) on delete restrict,
  machine_id uuid not null references public.factory_machines(id) on delete restrict,
  shift_id uuid not null references public.factory_shifts(id) on delete restrict,
  shift_date date not null,
  file_hash text not null unique check(file_hash ~ '^[a-f0-9]{64}$'),
  file_bucket text not null default 'factory-production-sheets' check(file_bucket='factory-production-sheets'),
  file_path text not null unique,
  original_file_name text not null,
  mime_type text not null check(mime_type in ('image/jpeg','image/png','application/pdf')),
  status text not null default 'draft' check(status in ('draft','confirmed','void')),
  header_data jsonb not null default '{}'::jsonb,
  head text, die text, cone text, mandrel text, od text, id_value text, pipe_size text,
  machine_no_written text, shift_written text, production_date_written text,
  pipe_length text, weight_per_pipe_kg numeric,
  end_thickness_min numeric, end_thickness_max numeric,
  barrel_thickness_min numeric, barrel_thickness_max numeric, product_note text,
  operator_name text, cutter_man text, batch_no text,
  previous_production integer, production_today integer, total_production integer,
  extraction_json jsonb not null default '{}'::jsonb,
  warnings jsonb not null default '[]'::jsonb,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  confirmed_by uuid references auth.users(id) on delete restrict, confirmed_at timestamptz,
  voided_by uuid references auth.users(id) on delete restrict, voided_at timestamptz, void_reason text,
  check ((status='confirmed' and confirmed_by is not null and confirmed_at is not null) or status<>'confirmed'),
  check ((status='void' and voided_by is not null and voided_at is not null and nullif(trim(void_reason),'') is not null) or status<>'void')
);
create unique index if not exists factory_production_machine_shift_date_unique
  on public.factory_production_sheets(machine_id,shift_id,shift_date) where status<>'void';
create index if not exists factory_production_date_department_idx on public.factory_production_sheets(shift_date,department_id,status);

create table if not exists public.factory_production_sheet_rows (
  id uuid primary key default gen_random_uuid(),
  sheet_id uuid not null references public.factory_production_sheets(id) on delete restrict,
  sl_no integer,
  pcs integer,
  weight_kg numeric,
  struck_out boolean not null default false,
  note text,
  extraction_fields jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check (pcs is null or pcs>=0), check(weight_kg is null or weight_kg>=0),
  unique(sheet_id,sl_no)
);
create index if not exists factory_production_rows_sheet_idx on public.factory_production_sheet_rows(sheet_id,sl_no);

create table if not exists public.factory_production_quality_checks (
  id uuid primary key default gen_random_uuid(),
  sheet_id uuid not null references public.factory_production_sheets(id) on delete restrict,
  sheet_row_id uuid references public.factory_production_sheet_rows(id) on delete restrict,
  sl_no integer,
  outer_dia_min numeric, outer_dia_max numeric,
  wall_thickness_min numeric, wall_thickness_max numeric,
  pinhole boolean, spider_line boolean, deep_line boolean, wavines boolean,
  vacuum_bubbles boolean, crack_depression boolean, black_spot_dust boolean,
  sign text,
  extraction_fields jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique(sheet_id,sl_no)
);
create index if not exists factory_production_quality_sheet_idx on public.factory_production_quality_checks(sheet_id,sl_no);

create table if not exists public.factory_production_sheet_crew (
  id uuid primary key default gen_random_uuid(),
  sheet_id uuid not null references public.factory_production_sheets(id) on delete restrict,
  employee_id uuid not null references public.factory_employees(id) on delete restrict,
  allocation_id uuid not null references public.factory_machine_allocations(id) on delete restrict,
  assigned_role text not null check(assigned_role in ('operator','helper')),
  overlap_start_at timestamptz not null,
  overlap_end_at timestamptz not null,
  overlap_minutes integer not null check(overlap_minutes>=0),
  created_at timestamptz not null default now(),
  unique(sheet_id,allocation_id)
);
create index if not exists factory_production_crew_sheet_idx on public.factory_production_sheet_crew(sheet_id,employee_id);

create or replace function public.factory_production_phase5_audit()
returns trigger language plpgsql security definer set search_path='' as $$
declare oldj jsonb; newj jsonb; rid text; changed text[];
begin
  if tg_op='DELETE' then raise exception 'Production records cannot be hard-deleted; void the sheet with a reason.'; end if;
  oldj:=case when tg_op='UPDATE' then to_jsonb(old) else null end; newj:=to_jsonb(new);
  rid:=coalesce(newj->>'id',newj->>'sheet_id','unknown');
  if tg_op='UPDATE' then select coalesce(array_agg(k),'{}') into changed from jsonb_each(newj) e(k,v) where oldj->k is distinct from v;
  else changed:=array(select jsonb_object_keys(newj)); end if;
  insert into public.factory_audit_log(table_name,record_id,action,old_row,new_row,changed_fields,changed_by,changed_at,reason,request_id)
  values(tg_table_name,rid,lower(tg_op),oldj,newj,changed,
    coalesce(nullif(current_setting('app.factory_actor_id',true),''),nullif(current_setting('request.jwt.claim.sub',true),''),nullif(newj->>'created_by',''),nullif(newj->>'confirmed_by',''),nullif(newj->>'voided_by',''))::uuid,
    now(),coalesce(nullif(current_setting('app.change_reason',true),''),nullif(newj->>'void_reason','')),nullif(current_setting('app.request_id',true),''));
  return new;
end $$;
revoke all on function public.factory_production_phase5_audit() from public,anon,authenticated;
grant execute on function public.factory_production_phase5_audit() to service_role;

create or replace function public.factory_production_no_delete()
returns trigger language plpgsql security definer set search_path='' as $$
begin raise exception 'Production records cannot be hard-deleted; void the sheet with a reason.'; end $$;
revoke all on function public.factory_production_no_delete() from public,anon,authenticated;
grant execute on function public.factory_production_no_delete() to service_role;

create or replace function public.factory_production_sheet_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.status='confirmed' and new.status<>'void' then raise exception 'Confirmed production sheets are immutable; void with a reason to correct.'; end if;
  if old.status='confirmed' and new.status='void' and
    (to_jsonb(new)-array['status','updated_at','voided_by','voided_at','void_reason']) is distinct from
    (to_jsonb(old)-array['status','updated_at','voided_by','voided_at','void_reason']) then
    raise exception 'A confirmed sheet can only be voided; its production values cannot be edited.';
  end if;
  if old.status='void' then raise exception 'Voided production sheets are immutable.'; end if;
  if new.status='void' and (nullif(trim(new.void_reason),'') is null or new.voided_by is null or new.voided_at is null) then raise exception 'A void requires an actor, time and reason.'; end if;
  return new;
end $$;
revoke all on function public.factory_production_sheet_guard() from public,anon,authenticated;
grant execute on function public.factory_production_sheet_guard() to service_role;

create or replace function public.factory_production_child_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare sheet_status text;
begin
  if tg_op='DELETE' then raise exception 'Production rows cannot be hard-deleted.'; end if;
  select status into sheet_status from public.factory_production_sheets where id=coalesce(new.sheet_id,old.sheet_id);
  if sheet_status<>'draft' then raise exception 'Rows can only be changed while the production sheet is a draft.'; end if;
  return new;
end $$;
revoke all on function public.factory_production_child_guard() from public,anon,authenticated;
grant execute on function public.factory_production_child_guard() to service_role;

drop trigger if exists factory_production_sheet_audit on public.factory_production_sheets;
create trigger factory_production_sheet_audit after insert or update on public.factory_production_sheets for each row execute function public.factory_production_phase5_audit();
drop trigger if exists factory_production_rows_audit on public.factory_production_sheet_rows;
create trigger factory_production_rows_audit after insert or update on public.factory_production_sheet_rows for each row execute function public.factory_production_phase5_audit();
drop trigger if exists factory_production_quality_audit on public.factory_production_quality_checks;
create trigger factory_production_quality_audit after insert or update on public.factory_production_quality_checks for each row execute function public.factory_production_phase5_audit();
drop trigger if exists factory_production_crew_audit on public.factory_production_sheet_crew;
create trigger factory_production_crew_audit after insert or update on public.factory_production_sheet_crew for each row execute function public.factory_production_phase5_audit();
drop trigger if exists factory_production_crew_append_only on public.factory_production_sheet_crew;
create trigger factory_production_crew_append_only before update or delete on public.factory_production_sheet_crew for each row execute function public.factory_production_no_delete();
drop trigger if exists factory_production_sheet_guard_trigger on public.factory_production_sheets;
create trigger factory_production_sheet_guard_trigger before update on public.factory_production_sheets for each row execute function public.factory_production_sheet_guard();
drop trigger if exists factory_production_rows_guard_trigger on public.factory_production_sheet_rows;
create trigger factory_production_rows_guard_trigger before update or delete on public.factory_production_sheet_rows for each row execute function public.factory_production_child_guard();
drop trigger if exists factory_production_quality_guard_trigger on public.factory_production_quality_checks;
create trigger factory_production_quality_guard_trigger before update or delete on public.factory_production_quality_checks for each row execute function public.factory_production_child_guard();
drop trigger if exists factory_production_sheet_no_delete_trigger on public.factory_production_sheets;
create trigger factory_production_sheet_no_delete_trigger before delete on public.factory_production_sheets for each row execute function public.factory_production_no_delete();
drop trigger if exists factory_production_crew_no_delete_trigger on public.factory_production_sheet_crew;
create trigger factory_production_crew_no_delete_trigger before delete on public.factory_production_sheet_crew for each row execute function public.factory_production_no_delete();

create or replace function public.factory_save_production_draft(p_actor_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare machine_row public.factory_machines; shift_row public.factory_shifts; sheet public.factory_production_sheets; h jsonb; f jsonb; rowj jsonb; q jsonb; row_record public.factory_production_sheet_rows; row_id uuid; role_ok boolean;
begin
  role_ok:=public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'supervisor') or public.factory_has_role(p_actor_id,'production_staff');
  if p_actor_id is null or not role_ok then raise exception 'Factory production access required'; end if;
  perform set_config('app.factory_actor_id',p_actor_id::text,true);
  perform set_config('app.change_reason','Production sheet draft saved after human review',true);
  select * into machine_row from public.factory_machines where id=(p_data->>'machine_id')::uuid and active and kind='machine';
  if machine_row.id is null then raise exception 'Choose an active production machine'; end if;
  if not public.factory_is_admin(p_actor_id) and not public.factory_can_access_department(p_actor_id,machine_row.department_id) then raise exception 'Department access required for this machine'; end if;
  select * into shift_row from public.factory_shifts where id=(p_data->>'shift_id')::uuid and code in ('FIRST','SECOND');
  if shift_row.id is null then raise exception 'Choose a configured First or Second shift'; end if;
  if nullif(p_data->>'shift_date','') is null or (p_data->>'file_hash') !~ '^[a-f0-9]{64}$' then raise exception 'Shift start date and a valid file hash are required'; end if;
  h:=coalesce(p_data->'extraction'->'header','{}'::jsonb); f:=coalesce(p_data->'extraction'->'footer','{}'::jsonb);
  insert into public.factory_production_sheets(department_id,machine_id,shift_id,shift_date,file_hash,file_path,original_file_name,mime_type,header_data,
    head,die,cone,mandrel,od,id_value,pipe_size,machine_no_written,shift_written,production_date_written,pipe_length,weight_per_pipe_kg,
    end_thickness_min,end_thickness_max,barrel_thickness_min,barrel_thickness_max,product_note,operator_name,cutter_man,batch_no,
    previous_production,production_today,total_production,extraction_json,warnings,created_by)
  values(machine_row.department_id,machine_row.id,shift_row.id,(p_data->>'shift_date')::date,p_data->>'file_hash',p_data->>'file_path',p_data->>'original_file_name',p_data->>'mime_type',h,
    h#>>'{head,value}',h#>>'{die,value}',h#>>'{cone,value}',h#>>'{mandrel,value}',h#>>'{od,value}',h#>>'{id,value}',h#>>'{size,value}',h#>>'{mc_no,value}',h#>>'{shift,value}',h#>>'{date,value}',h#>>'{pipe_length,value}',nullif(h#>>'{weight_per_pipe_kg,value}','')::numeric,
    nullif(h#>>'{end_thickness_min,value}','')::numeric,nullif(h#>>'{end_thickness_max,value}','')::numeric,nullif(h#>>'{barrel_thickness_min,value}','')::numeric,nullif(h#>>'{barrel_thickness_max,value}','')::numeric,h#>>'{product_note,value}',h#>>'{operator,value}',h#>>'{cutter_man,value}',h#>>'{batch_no,value}',
    nullif(f#>>'{previous_production,value}','')::integer,nullif(f#>>'{production_today,value}','')::integer,nullif(f#>>'{total_production,value}','')::integer,p_data->'extraction',coalesce(p_data->'warnings','[]'::jsonb),p_actor_id)
  returning * into sheet;
  for rowj in select value from jsonb_array_elements(coalesce(p_data->'extraction'->'rows','[]'::jsonb)) loop
    insert into public.factory_production_sheet_rows(sheet_id,sl_no,pcs,weight_kg,struck_out,note,extraction_fields)
    values(sheet.id,nullif(rowj#>>'{sl_no,value}','')::integer,nullif(rowj#>>'{pcs,value}','')::integer,nullif(rowj#>>'{weight_kg,value}','')::numeric,coalesce((rowj#>>'{struck_out,value}')::boolean,false),rowj#>>'{note,value}',rowj)
    returning * into row_record;
  end loop;
  for q in select value from jsonb_array_elements(coalesce(p_data->'extraction'->'quality_rows','[]'::jsonb)) loop
    select id into row_id from public.factory_production_sheet_rows where sheet_id=sheet.id and sl_no=nullif(q#>>'{sl_no,value}','')::integer;
    insert into public.factory_production_quality_checks(sheet_id,sheet_row_id,sl_no,outer_dia_min,outer_dia_max,wall_thickness_min,wall_thickness_max,
      pinhole,spider_line,deep_line,wavines,vacuum_bubbles,crack_depression,black_spot_dust,sign,extraction_fields)
    values(sheet.id,row_id,nullif(q#>>'{sl_no,value}','')::integer,nullif(q#>>'{outer_dia_min,value}','')::numeric,nullif(q#>>'{outer_dia_max,value}','')::numeric,nullif(q#>>'{wall_thickness_min,value}','')::numeric,nullif(q#>>'{wall_thickness_max,value}','')::numeric,
      nullif(q#>>'{checks,pinhole,value}','')::boolean,nullif(q#>>'{checks,spider_line,value}','')::boolean,nullif(q#>>'{checks,deep_line,value}','')::boolean,nullif(q#>>'{checks,wavines,value}','')::boolean,nullif(q#>>'{checks,vacuum_bubbles,value}','')::boolean,nullif(q#>>'{checks,crack_depression,value}','')::boolean,nullif(q#>>'{checks,black_spot_dust,value}','')::boolean,q#>>'{sign,value}',q);
  end loop;
  return to_jsonb(sheet);
end $$;
revoke all on function public.factory_save_production_draft(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.factory_save_production_draft(uuid,jsonb) to service_role;

create or replace function public.factory_confirm_production_sheet(p_actor_id uuid,p_sheet_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare sheet public.factory_production_sheets; shift_row public.factory_shifts; window_start timestamptz; window_end timestamptz;
begin
  if p_actor_id is null or not (public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'supervisor') or public.factory_has_role(p_actor_id,'production_staff')) then raise exception 'Factory production confirmation access required'; end if;
  select * into sheet from public.factory_production_sheets where id=p_sheet_id for update;
  if sheet.id is null then raise exception 'Production sheet not found'; end if;
  if not public.factory_is_admin(p_actor_id) and not public.factory_can_access_department(p_actor_id,sheet.department_id) then raise exception 'Department access required'; end if;
  if sheet.status<>'draft' then raise exception 'Only draft production sheets can be confirmed'; end if;
  perform set_config('app.factory_actor_id',p_actor_id::text,true); perform set_config('app.change_reason','Production sheet confirmed',true);
  select * into shift_row from public.factory_shifts where id=sheet.shift_id;
  window_start:=(sheet.shift_date+shift_row.start_time) at time zone 'Asia/Kolkata';
  window_end:=((sheet.shift_date+case when shift_row.crosses_midnight then 1 else 0 end)+shift_row.end_time) at time zone 'Asia/Kolkata';
  insert into public.factory_production_sheet_crew(sheet_id,employee_id,allocation_id,assigned_role,overlap_start_at,overlap_end_at,overlap_minutes)
  select sheet.id,a.employee_id,a.id,a.assigned_role,greatest(a.start_at,window_start),least(coalesce(a.end_at,window_end),window_end),
    greatest(0,floor(extract(epoch from(least(coalesce(a.end_at,window_end),window_end)-greatest(a.start_at,window_start)))/60)::int)
  from public.factory_machine_allocations a
  where a.machine_id=sheet.machine_id and a.shift_id=sheet.shift_id and a.shift_date=sheet.shift_date and a.voided_at is null
    and a.start_at<window_end and coalesce(a.end_at,window_end)>window_start
  on conflict(sheet_id,allocation_id) do nothing;
  update public.factory_production_sheets set status='confirmed',confirmed_by=p_actor_id,confirmed_at=now(),updated_at=now() where id=sheet.id returning * into sheet;
  return to_jsonb(sheet);
end $$;
revoke all on function public.factory_confirm_production_sheet(uuid,uuid) from public,anon,authenticated;
grant execute on function public.factory_confirm_production_sheet(uuid,uuid) to service_role;

create or replace function public.factory_void_production_sheet(p_actor_id uuid,p_sheet_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare sheet public.factory_production_sheets;
begin
  if p_actor_id is null or not (public.factory_is_admin(p_actor_id) or public.factory_has_role(p_actor_id,'supervisor')) then raise exception 'Factory supervisor access required to void a production sheet'; end if;
  if nullif(trim(p_reason),'') is null then raise exception 'A reason is required to void a production sheet'; end if;
  select * into sheet from public.factory_production_sheets where id=p_sheet_id for update;
  if sheet.id is null then raise exception 'Production sheet not found'; end if;
  if not public.factory_is_admin(p_actor_id) and not public.factory_can_access_department(p_actor_id,sheet.department_id) then raise exception 'Department access required'; end if;
  if sheet.status='void' then raise exception 'Production sheet is already void'; end if;
  perform set_config('app.factory_actor_id',p_actor_id::text,true); perform set_config('app.change_reason',trim(p_reason),true);
  update public.factory_production_sheets set status='void',voided_by=p_actor_id,voided_at=now(),void_reason=trim(p_reason),updated_at=now() where id=sheet.id returning * into sheet;
  return to_jsonb(sheet);
end $$;
revoke all on function public.factory_void_production_sheet(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.factory_void_production_sheet(uuid,uuid,text) to service_role;

do $$ declare t text; begin
  foreach t in array array['factory_production_sheets','factory_production_sheet_rows','factory_production_quality_checks','factory_production_sheet_crew'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select,insert,update,delete on public.%I to service_role',t);
  end loop;
end $$;

-- The backend must create the private `factory-production-sheets` Storage bucket.
-- Verification: select tablename,policyname from pg_policies where schemaname='public' and tablename like 'factory_production_%';
