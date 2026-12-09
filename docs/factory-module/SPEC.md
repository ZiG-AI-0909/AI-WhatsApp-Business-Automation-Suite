# Sudarshan Factory ERP

## Purpose

Provide one shared factory ERP inside the existing Sudarshan Portal to report workforce hours, material usage, and product output. The feature is gated by `FACTORY_MODULE_ENABLED` and uses the connected Supabase project. Factory tables live in `public` and use the `factory_` prefix. Existing stock tables and other portal modules are not modified.

## Confirmed operating decisions

- First shift is 06:00–18:00. Second shift is 18:00–06:00 and crosses midnight. A shift's business date is the date it starts. Both initial shift rows are editable records in `factory_shifts`.
- Grace, break, regular-hours, and overtime settings remain null until supplied. Until overtime is configured, report worked hours only.
- Supervisors assign operators and helpers to a machine or a department work area. Extrusion must support a team/work-area assignment across its machines.
- Attendance will later be imported from an external HR software API, with generic CSV upload as fallback. No biometric-device handling or vendor-specific API is part of this module.
- No stock integration or link to `stock_products` for now. Material usage will be recorded within factory ERP when that phase is approved.
- Employee ID format: `SEPL-E0001` onward. Unknown employment state is `unspecified` / “Not yet specified.”
- Factory roles: `admin`, `supervisor`, `production_staff`, `hr_attendance`, `viewer`. Existing env/team super-admins count as factory admins. Supervisors and scoped users are limited by `factory_user_departments`.
- The backend uses its service-role Supabase client. Every factory route must enforce factory roles and department scope. Every factory table has RLS enabled with no policies for `anon` or `authenticated`; access is through the authenticated backend only. Critical workflow writes in later phases use database functions and verified caller identity.
- Operational data is not hard-deleted. Corrections/cancellations are retained with audit details.

## Phase plan

1. Read-only architecture, live schema, and workbook inspection.
2. Access foundation, departments, employees, machines/work areas, editable shifts, workbook import preview and confirmed idempotent import.
3. Attendance import adapter for the future HR API and CSV fallback; no biometric device integration.
4. Supervisor allocation board and allocation history.
5. Product specifications and production entries.
6. Mixture batches, raw material definitions, unit conversions, and material consumption (no stock posting unless separately approved).
7. Hours, production, material dashboards and exports.
8. Full role matrix, RLS/RPC security verification, and audit viewer.
9. Regression, staging, and deployment checklist.

## Workbook import requirements

The supplied workbook has a Summary sheet and 11 department sheets. Import only numbered, named staff rows, not explanatory notes. Preserve source sheet, row, and raw name. Strip `(P)` from display names and set status Permanent. Unmarked/“Not specified” status remains unknown. Missing shifts remain unassigned and are flagged. Empty “Vacant / Not specified” Coupler helper rows are previewed as vacancies and not imported as employees. Retain the original designation and use editable designation-to-primary-role mappings. Keep free-text machine assignments as source notes; do not infer historical attendance or allocations.

The CNC sheet is a merged-cell visual machine board and needs a dedicated parser. “Under Maintenance” maps to machine status; “Auto Machine” is a machine type/note; “No Operator”, “Not assigned”, and “Not provided” are absence of allocation, never employees or statuses. Fuzzy or cross-department name matches require an explicit administrator decision and are never merged automatically. Import must show a preview and be idempotent by workbook hash/source row.

## Core data model proposal

`factory_user_roles`, `factory_user_departments`, `factory_departments`, `factory_employees`, `factory_shifts`, `factory_shift_overtime_rules`, `factory_machines`, `factory_machine_status_history`, `factory_designation_role_mappings`, `factory_counters`, `factory_import_batches`, `factory_import_rows`, and `factory_audit_log`.

Later phases add attendance punches/imports, allocation/event history, production entries/specifications, raw materials/UOM/mixture batches, and reports. All business timestamps are `timestamptz`, displayed in Asia/Kolkata; date-only shift fields are based on shift start date. India fiscal year is April–March for any fiscal-year-scoped counters.

## Security and integrity

Enable `btree_gist` for allocation overlap constraints in its later migration. Enable RLS on every factory table and leave default-deny policies. Enforce department scope in backend middleware and SQL helpers. Use database constraints for invariants and transactions for multi-row writes. No hard deletes for operational records. Do not alter existing tables without a reviewed dependency plan.

## Phase 2 acceptance

- Live schema confirms no `factory_` tables before migration.
- Workbook preview reports 73 numbered named people, Coupler vacancies separately, all departments/machines/work areas, role mapping, missing shifts, CNC machine statuses/types, and duplicate candidates.
- Permanent suffix is stripped while source raw text remains. Unspecified values stay unspecified.
- No duplicate is auto-merged. Commit requires explicit preview confirmation and decisions for potential duplicates; repeat import of the same hash creates no duplicate records.
- Two editable shift records are created: 06:00–18:00 and 18:00–06:00. Grace, break, regular/overtime defaults remain unset.
- RLS is enabled with no client policies, and backend routes enforce role and department scope.

## Open decisions retained

HR provider/API contract; attendance correction/approval and import timing; exact supervisor-to-department access; cross-department lending approval; standing roster; production products and units outside pipes; output-per-hour denominator; mixture batch semantics/capacity/wastage rules; material UOM definitions; privacy and retention; Hindi/Kannada labels. Do not infer these rules.

## Original user specification (preserved verbatim)

Company: Sudarshan Extrusions Pvt. Ltd. Target: my existing Sudarshan Portal (React/Vite frontend on Vercel, Node/Express backend on Render, Supabase Postgres + Auth + Storage). Build this as a new module INSIDE the existing portal, not as a standalone app.
You are GitHub Copilot in Agent Mode acting as a senior full-stack engineer and database architect. Follow these rules for the whole project:
1. Inspect before you code. Phase 1 is read-only. Write no code and no SQL until I approve your Phase 1 report.
2. Phase gating. Work one phase at a time (section 15). Before each phase, list every file you will create or modify, with one line on why, and wait for me to reply "approved". After each phase, send the report in section 16.
3. Never invent business rules. Anything unclear is in section 17 (Open Questions). Build it as an admin-configurable setting with a safe default, say which default you used, and ask me. Do not silently choose.
4. Never run destructive or production SQL yourself. Produce numbered, idempotent migration files plus a rollback note. I will run them in the Supabase SQL editor (staging first).
5. Do not break existing features: Stock Management, product inventory, movement history, location allocation, workbook import, Excel reporting, WhatsApp CRM, quotations, vendor KYC, technician partner registrations, storage management. Do not redesign unrelated modules.
6. No dummy data in production code. No hardcoded employee names, machines, shifts, materials or recipes. The only seed source is the workbook import in section 3, run through the import preview.
7. Save this whole specification in the repo as docs/factory-module/SPEC.md and add a short pointer to it in .github/copilot-instructions.md (create it if missing) so the requirements survive across chat sessions.
From a schema export I have seen:
- Every existing business table is per-user multi-tenant: it has user_id uuid references auth.users with RLS on it. The factory module is different. It is one company, many users (admin, supervisors, HR, production staff, viewers) who all work on shared data. So the existing "user_id owns the row" pattern does NOT fit. You must design a company-wide, role-based access model (section 7).
- Existing tables that look related but are NOT for this module. Do not reuse, rename or alter them: 
  - technician_staff (field technician-partner staff with a PIN login) and employee_id_sequences (ID counters for those technician staff by state code).
  - app_settings (per-user key/value). Do not store shift or overtime configuration there.
- Existing patterns worth reusing: profiles (1:1 with auth.users), quotation_counters (per-fiscal-year atomic counters, a good pattern for Batch IDs), storage_* tables (admin-only access with audit-style history), jsonb used for flexible detail.
- The schema export I have shows NO stock/inventory tables and NO roles/permissions table. My requirements mention Stock Management, product inventory, movement history and location allocation. Find where those live (another schema, another repo, or another Supabase project) and how the portal currently decides who is an admin. If inventory is not reachable from this codebase, STOP and ask me before designing stock integration.
- Time zone for all business logic and display is Asia/Kolkata. Store timestamptz; derive business dates in IST.
- Fiscal year in India runs April to March (relevant for batch numbering).
Inspect the repository and, where you have access, the Supabase project. Report on each item:
1. Repo layout (frontend, backend, shared code), package manager, Node version, build and test tooling, lint rules, existing test framework (if none, say so).
2. Frontend: routing, layout shell, sidebar/navigation component, design tokens/theme, UI component library, form library, table component, date picker, chart library, toast/notification pattern, loading and error patterns, i18n, mobile breakpoints.
3. Backend: Express structure, middleware, how requests are authenticated (Supabase JWT?), which Supabase key the backend uses (service role bypasses RLS; if used, where is authorization enforced?), rate limiting, error format, validation library, how Excel/PDF reports are generated today, file upload handling.
4. Supabase: connection helpers, migration folder and naming convention, how migrations were applied so far, existing RLS style, existing SQL functions/RPCs/triggers, extensions enabled (btree_gist, pgcrypto, pg_cron), Storage buckets.
5. Auth and authorization: how the portal identifies an admin today, whether any roles table, claim or env-var allowlist exists, how profiles is populated.
6. Existing employee/department/machine/inventory data anywhere in the portal (tables, JSON settings, spreadsheets in the repo). List any that overlap with this module.
7. Existing Stock Management: tables, movement/transaction model, location allocation, how a stock deduction is recorded today, units of measure, whether raw materials such as PVC resin exist as items.
8. Existing workbook import and Excel reporting code that can be reused for the employee import and the 15 reports.
9. Deployment: environment variables, Render free-tier constraints (cold starts, no persistent disk), Vercel config.
10. Risks: anything in this spec that conflicts with the existing architecture.
Deliverable of Phase 1: a written report (no code) containing the findings above, a proposed table-name prefix (default factory_), a proposed module folder structure that follows existing conventions, a list of conflicts, and your questions. Then stop and wait for my approval.
I will place this file in the repo (ask me for the path if you cannot find it). I have inspected it. It has 12 sheets: a Summary sheet plus one sheet per department. Facts you must design around:
Total 73 personnel rows. Each department sheet has two blocks: "MACHINE / WORK AREA DETAILS" (machine no., description, status) and "SHIFT-WISE STAFF DETAILS" (S.No., Shift, Machine/Area Assignment, Designation/Role, Employee Name, Employment Status).

Parsing rules and data-quality traps (handle all of them explicitly):
- Employee names carry a (P) suffix for permanent staff, sometimes without a space (Kartik(P)). Strip it from the name and set employment status Permanent. Preserve the original raw text in an import-source column for audit.
- "Employment Status = Not specified" means unknown. It does NOT mean Temporary or Contract. Support an explicit "Not yet specified" state in the Employee Master so an admin can complete it later. Never guess.
- Shift values are only "First Shift" and "Second Shift". No times are given. Three departments (Loading CNC, Bundle Loading & Unloading, Office) have shift "Not specified". Import those as shift = null (unassigned) and flag them for the admin.
- Designations present: Operator, Senior Operator, Helper, Cutter Man, Supervisor, Packing Staff, Loading Staff, Incharge, Manager, Accountant. Keep the original text as designation. Map to the Primary Role list (Operator / Helper / Supervisor / Staff / Other) through an editable mapping table, not hardcoded if statements, and show the mapping in the import preview.
- Extrusion: the sheet states that all 6 machines are handled collectively by the shift team (3 operators in First Shift, 4 in Second Shift) and that operators are NOT assigned one-to-one to machines. Do not turn this into fake per-machine allocations.
- CNC sheet is a visual status board (4 machines per row, rows of merged cells), not a table. Write a dedicated parser. Per machine it gives "First: <name | Under Maintenance | Auto Machine | No Operator>" and "Second: <name | Not assigned | Not provided>". Handle it as follows: 
  - "Under Maintenance" (First Shift column, machines 2, 9, 10, 13) is a machine maintenance status. Import it to the machine, not to a shift.
  - "Auto Machine" (machine 1) is a machine type/note, not a status.
  - "No Operator", "Not assigned" and "Not provided" are absence of an allocation, not statuses and not names. Never create employees or machine statuses from them.
- The names on the CNC board and in the staff list can disagree in spelling or role. Reconcile and report mismatches.
- Names that look alike across departments, such as "Prashantjeet" (Coupler) and "Prasanthjit Das" (CNC), "Hitesh" and "Jitesh", "shambu" (Late CNC) and "shambu das" (Loading CNC), may or may not be the same person. Detect them and ask the admin to confirm "same person" or "different person". Never auto-merge on fuzzy match.
- Some rows are blank: "Vacant / Not specified" helper rows in Coupler Fitting Second Shift have no name. Skip them, but list them as vacancies in the preview.
- Mixed capitalisation and stray spaces in names. Normalise for duplicate detection only. Store the cleaned display name and keep the raw text.
- Entries such as "Machine 1 / Machine 2 (as listed)" are free text. Keep them as source notes; do not parse them into allocations.
- Do not turn the workbook's shift-wise assignments into historical allocation or attendance records. It is a roster snapshot, not history. Offer an optional "standing roster / default assignment" table (employee, department, shift, default machine, role) that only pre-fills the supervisor board. Ask me before enabling it (see Open Questions).
1. Table prefix factory_ (confirm in Phase 1). All tables in public unless the existing project uses a separate schema.
2. Enable btree_gist for overlap-prevention exclusion constraints.
3. Authorization is enforced in the database (RLS and RPC functions) AND in the backend, never only in the UI. 
   - If the existing backend uses the Supabase service-role key, it bypasses RLS. For this module, use a user-scoped Supabase client built from the caller's JWT for all normal reads and writes so RLS really applies. Use the service role only for admin-only jobs (workbook import commit, report generation if needed) after the backend has verified the caller's role itself.
   - Critical writes (allocate, transfer, punch, correct, record batch, post stock) go through SQL functions (RPCs) that read auth.uid() from the JWT, never a user id passed by the client.
4. Use SECURITY DEFINER helper functions for role checks (factory_has_role, factory_can_access_department, factory_is_admin), with set search_path = '' and fully qualified names, to avoid RLS recursion and search-path attacks.
5. No hard deletes on operational data. See section 8.
6. Every list endpoint is paginated and date-bounded. Add indexes for every filter used in the dashboard and reports.
7. Gate the whole module behind a feature flag (FACTORY_MODULE_ENABLED or equivalent) so I can deploy dark and enable it per role.
Normalised, with primary keys, foreign keys, unique constraints, CHECK constraints, indexes, created_at/created_by/updated_at/updated_by, and voided_at/voided_by/void_reason where records can be cancelled. Produce an ER diagram (Mermaid) in Phase 1/2 for my approval.

Access / identity
- factory_user_roles (user_id â†’ auth.users, role in: admin, supervisor, production_staff, hr_attendance, viewer; active; granted_by). Unique (user_id, role).
- factory_user_departments (user_id, department_id): which departments a supervisor, production user or HR user may access. Admin implicitly has all.
- Link an employee to a login with factory_employees.auth_user_id (nullable, unique), only for employees who log in.
Master data
- factory_departments: id, code, name, sort_order, active. Seeded only by the workbook import and admin UI.
- factory_employees: id, employee_code (unique, generated by a race-safe counter; format is an Open Question, default SEPL-E0001), full_name, normalized_name, department_id (home department), assigned_department_id (nullable, current working department), designation (free text), primary_role (operator, helper, supervisor, staff, other), employment_status (permanent, temporary, contract, unspecified), active, date_of_joining (nullable), phone (nullable), email (nullable), biometric_id (nullable, unique), auth_user_id, import_batch_id, source_sheet, source_row, source_raw_text, notes.
- factory_shifts: id, name, start_time, end_time, crosses_midnight (derived or stored, validated), grace_minutes, break_minutes, regular_minutes, active. Plus factory_shift_overtime_rules (shift or department scope: overtime_after_minutes, minimum_overtime_minutes, rounding_minutes, requires_approval, optional multiplier). All admin-configurable. No default times: the workbook has none.
- factory_machines: id, department_id, machine_no (text, unique per department), name, machine_type, capacity (numeric) + capacity_unit, kind (machine / work_area), operational_status (running, idle, under_maintenance, breakdown, not_operational), maintenance_status/notes, active, notes. Support work areas with no machine number.
- factory_machine_status_history: machine_id, status, from_at, to_at, changed_by, reason (append-only).
- factory_holidays and factory_weekly_off_rules (admin-configured; the weekly-off day is an Open Question).
- factory_leaves: employee_id, from_date, to_date, leave_type, status (requested/approved/rejected), approved_by. Minimal: only enough to mark attendance "Approved leave". No balances unless I ask.
Attendance
- factory_attendance_punches (raw, append-only): employee_id, punched_at, direction (in/out/break_start/break_end), source (manual, web, mobile, biometric_csv, biometric_api), device_id (nullable), raw jsonb, created_by. Unique (source, device_id, employee_id, punched_at) so re-imports cannot duplicate.
- factory_attendance (one row per employee per shift per shift_date): employee_id, department_id (snapshot), shift_id, shift_date, check_in_at, check_out_at, break_minutes, work_minutes, regular_minutes, overtime_minutes, late_minutes, early_departure_minutes, status (present, absent, weekly_off, approved_leave, holiday, missed_punch), entry_source, approved_by, approved_at, remarks. Unique (employee_id, shift_date, shift_id). shift_date is the date the shift STARTED (so a night shift ending next morning stays on the start date).
- factory_attendance_breaks: attendance_id, break_start_at, break_end_at (CHECK end > start; no overlap within one attendance).
- factory_attendance_corrections: attendance_id, requested_by, requested_at, change set (old and new values), reason (mandatory), status (pending/approved/rejected), approved_by, approved_at. Manual entries and missed-punch fixes use this same approval flow. Original punches are never edited.
Allocation
- factory_machine_allocations (the history IS this table; never overwritten): id, employee_id, machine_id, department_id, shift_id, shift_date, assigned_role (operator/helper/other), start_at, end_at (null = currently active), supervisor_id (auth user), reason, override_reason (nullable), voided_at/by/reason, created_at. 
  - CHECK end_at is null or end_at > start_at.
  - No overlapping active assignments per employee, enforced by the database: 
    sql
    ```sql
    create extension if not exists btree_gist;
    alter table factory_machine_allocations
      add constraint factory_alloc_no_overlap
      exclude using gist (
        employee_id with =,
        tstzrange(start_at, coalesce(end_at, 'infinity'::timestamptz), '[)') with &&
      ) where (voided_at is null);
    ```
    The application check is only for friendly error messages. The constraint is the final guard.
- factory_allocation_events (append-only log): allocation_id, event_type (assigned, transferred, ended, overridden, voided), from_machine_id, to_machine_id, employee_id, event_at, by_user, reason.
- Optional factory_default_roster (standing roster, see section 3), only if I approve.
- A transfer = in ONE transaction: lock the employee row, close the old allocation (end_at = transfer time), insert the new allocation (start_at = same transfer time), write the event row with previous machine, new machine, reason. Concurrency-safe and idempotent through a client-supplied idempotency key.
Production
- factory_product_specs: category, pipe_type, diameter_mm, length, pressure_class/specification, unit, active. Admin-managed; no hardcoded list.
- factory_production_entries: id, production_date, shift_id, department_id, machine_id, product_spec_id (+ snapshot text of category, type, diameter, length, specification), start_at, end_at, total_qty, total_weight (nullable), accepted_qty, rejected_qty, rejection_reason, remarks, recorded_by, voided_*. CHECKs: accepted_qty + rejected_qty = total_qty, all quantities >= 0, end_at > start_at, rejection_reason required when rejected_qty > 0. Multiple entries per machine per shift are allowed.
- View factory_v_production_workforce: joins each production entry to the allocations overlapping its [start_at, end_at) window. Production is never attributed to a single operator. The view returns everyone assigned during that window with the overlap minutes, so reports show the whole crew.
Mixture
- factory_raw_materials: code (unique), name, category, base_uom, optional inventory_item_id link to the existing stock item, active.
- factory_uom and factory_uom_conversions (kg, gram, litre, etc.) so mixed units are converted explicitly, never assumed.
- factory_mixture_recipes and factory_mixture_recipe_lines (optional templates; fully editable; nothing hardcoded).
- factory_mixture_batches: batch_no (unique, generated, see counters), production_date, shift_id, machine_id (a mixture machine), start_at, end_at, operator_employee_id, number_of_batches, total_input_qty (computed from lines), total_output_qty, wastage_qty (computed = input - output, CHECK not negative unless I allow a configurable tolerance), remarks, recorded_by, voided_*.
- factory_mixture_batch_helpers: batch_id, employee_id.
- factory_mixture_batch_materials: batch_id, raw_material_id, quantity, uom, quantity_in_base_uom, remarks. A batch has many lines.
- factory_stock_postings (only if inventory integration is approved): batch_id, raw_material_id, stock_transaction_ref, posted_at, posted_by, status (posted/reversed), unique (batch_id, raw_material_id) as the idempotency key.
- factory_counters (name, fiscal_year, last_number) incremented atomically (insert ... on conflict do update ... returning) for batch numbers and employee codes. Follow the quotation_counters pattern.
Audit
- factory_audit_log: id, table_name, record_id, action (insert/update/void), old_row jsonb, new_row jsonb, changed_fields, changed_by, changed_at, reason, request_id.
- factory_import_batches (workbook import runs): file name, file hash, status, counts, committed_by, committed_at.
- CRUD for employees, departments, machines, shifts (admin; HR may manage employees).
- Import pipeline: upload workbook â†’ parse â†’ preview â†’ validate â†’ duplicate detection â†’ admin decisions â†’ commit. Nothing is saved before the admin confirms.
- Preview shows per department: employees to create, vacancies skipped, machines/work areas to create, status mapping, role mapping, shift mapping, unspecified shifts, warnings (section 3 traps), and duplicate candidates with "same person / different person" choices.
- Duplicate detection: exact normalised-name match inside one department = block; fuzzy match or same name across departments = needs explicit admin decision; match against employees already in the database.
- The import is idempotent: re-running with the same file must not create duplicates (use file hash, source_sheet + source_row, and normalised name). Records every run in factory_import_batches.
- Do not fill missing contact details, joining dates or employment statuses. Leave them empty for the admin to complete later. Provide a "Needs completion" filter and counter on the Employee Master.
- Configurable fields: name, start, end, grace, break, working hours, overtime rules, cross-midnight.
- Provide factory_shift_window(shift_id, shift_date) returns tstzrange that handles shifts crossing midnight (start on date D, end on D+1). Every attendance, allocation and production record stores shift_id and shift_date and must lie within (or be validated against) the correct window.
- An attendance punch is matched to a shift by shift window plus a configurable early/late tolerance. If ambiguous, mark it for review instead of guessing.
- Capabilities: check-in, check-out, break start/end, total working time, regular time, overtime, late arrival, early departure, absent, weekly off, approved leave, holiday, missed-punch correction, manual entry with supervisor/admin approval.
- Calculations (a single SQL function, unit-tested, used by every report): 
  - work_minutes = (check_out - check_in) - break_minutes
  - regular_minutes = least(work_minutes, shift.regular_minutes)
  - overtime_minutes = max(0, work_minutes - overtime_after_minutes) after rounding and minimum rules; approval required if the rule says so
  - late_minutes = max(0, check_in - (shift_start + grace)), early_departure_minutes = max(0, shift_end - check_out) with a configurable tolerance
- An open attendance (checked in, no check-out) is "currently working". Handle a missing check-out with a missed-punch flag and a correction request. Do not invent a check-out time.
- Attendance and machine allocation are separate records. An employee can be present with no machine. Do not require allocation for attendance, and do not require attendance to exist for the database to store an allocation. Presence is a soft eligibility rule in the UI (override with mandatory reason, section 6.4).
- Biometric readiness: build the factory_attendance_punches staging table, a CSV import with column mapping and dedupe, and an idempotent function that turns punches into attendance rows. Do NOT assume a device brand or protocol. Document the HTTP ingestion endpoint design (API-key per device, idempotent) as a stub and wait for the device details.
- Mobile-friendly self or supervisor check-in/out screen (who is allowed to punch is an Open Question).
Workflow: select date â†’ shift â†’ department â†’ see all machines in that department and the employees present in that shift â†’ pick an operator â†’ pick one or many helpers â†’ assign to a machine â†’ save â†’ change assignments during the shift.

Rules, all enforced in the database and in the backend:
1. An employee cannot have overlapping active allocations, and cannot be on two machines at once (the exclusion constraint above).
2. Supervisors can allocate operators and helpers, and move either between machines during a shift.
3. Every transfer is recorded as an event and the previous allocation is closed, not overwritten. Example: Operator A on Machine 1 is moved to Machine 4 at 1:00 PM â†’ row 1 (Machine 1, start â†’ 13:00) and row 2 (Machine 4, 13:00 â†’ open) both remain for reporting.
4. A transfer needs a time (default now), the new machine, and a reason (mandatory, picked from a configurable list plus free text).
5. Only employees who are active, belong to (or are explicitly lent to) the department, and are present (checked in, not checked out) appear by default. A clearly labelled override lets an authorised user pick anyone else, with a mandatory override reason, recorded in the allocation and the audit log.
6. Supervisors only see and change their authorised departments (via factory_user_departments). Admins see everything.
7. Back-dated edits are limited to a configurable window for supervisors. Anything older needs admin approval with a reason.
8. When an employee checks out, or the shift ends, any still-open allocation is auto-closed at that time by a database function or job, and flagged. Behaviour is configurable.
9. Machines with under_maintenance, breakdown or not_operational status cannot receive allocations unless overridden with a reason.
10. Support work areas and team-based departments (for example Extrusion, where the crew works all 6 machines collectively) without forcing a one-to-one assignment. The model must allow allocating to a work_area target, or to several machines at once with different time windows. Which one Extrusion uses is an Open Question. Build the capability, not the assumption.
11. Allocation edits that remove or change a row create a new event; the original row stays (void with reason).
Visual allocation board (desktop-first): one card per machine showing Machine number | Operator | Helpers | Shift | Current status | Assignment time; unallocated-present employees panel with search; selection-based assignment as the primary interaction (select employee â†’ select machine); drag-and-drop as an enhancement (keyboard-accessible, with a non-drag fallback that works on touch); a transfer dialog; an allocation history drawer per machine and per employee; live refresh.
- Machine-wise and shift-wise entry form with the fields in section 5. Product category, pipe type, diameter, length and specification come from factory_product_specs dropdowns. Allow adding specs from the form if the user's role permits.
- CNC, Coupler Fitting, Late CNC, Loading CNC and Grinder do not necessarily produce "pipes" (couplers, fittings, regrind in kg). Do not assume pipes only. Support product category and unit per spec. See Open Questions.
- Calculations (SQL functions/views): total produced, accepted, rejected, rejection %, production per hour (accepted/total hours, define clearly and document), machine-wise daily, shift-wise, department-wise, monthly, and employee allocation + production history through the workforce view.
- Multiple entries per machine per shift. Warn (do not block) on overlapping production windows for the same machine.
- Corrections are made by voiding and re-entering, or by an audited edit with a reason. No deletes.
- Dedicated module separate from pipe production.
- Mixture machines and capacities are admin-editable: Jogendra Mixture Machine new (175 kg) and old (75 kg) are the current data only; read them from the import, do not hardcode.
- Every batch has a unique generated Batch ID (format is an Open Question; default MIX-000001, optionally fiscal-year scoped). Generation must be race-safe.
- One batch contains many material lines. Materials, quantities and recipes are fully configurable. The "MIX-001: PVC Resin 100 kg, Calcium Carbonate 30 kg, Processing Aid 2 kg, Stabilizer 3 kg, total 135 kg" example from my brief is illustration only. Do not hardcode, seed or ship it.
- Calculate: batch total input, material-wise and batch-wise consumption, mixture output, wastage, daily mixture production, shift-wise material usage, monthly material consumption, material wastage, consumption history, batch history. Convert units explicitly through the UoM tables.
- Capacity check: warn when batch input exceeds the machine capacity (warn or block is an Open Question).
- Stock deduction (only if Phase 1 confirms inventory is reachable and I approve): 
  - Post inside the same database transaction as the batch save, through the existing stock-transaction mechanism.
  - Idempotent: unique key (batch, material) so a retry or double-click can never deduct twice.
  - Corrections post a reversal transaction. Never edit or delete a posted stock transaction.
  - Handle insufficient stock according to the existing inventory rules, and tell me what they are.
  - Keep a transaction-level record in factory_stock_postings.
- Enable RLS on every new table. Write explicit policies per role and operation, using the SECURITY DEFINER helpers. Default deny.
- Department scoping is enforced in RLS, not just filtered in queries.
- Correction approvals: the requester cannot approve their own request.
- Provide an admin screen to grant/revoke roles and department access, with audit.
- Whether HR and Viewer are limited to certain departments is an Open Question. Default: HR and Viewer see all departments, read/write limited to their role.
- Produce a role Ã— table Ã— operation matrix in the Phase 8 report and prove it with automated tests (a supervisor of Extrusion must fail to read or write CNC data at the SQL level, not only in the UI).
- Generic audit trigger on every operational table writes to factory_audit_log: who, what, old value, new value, when, reason. The reason comes from a transaction-local setting (set_config('app.change_reason', ..., true)) set by the RPC, and is mandatory for corrections, transfers, overrides, voids, and edits to production or consumption records.
- Revoke DELETE on operational tables from all application roles and add a BEFORE DELETE trigger that raises an exception. Cancellation is a void with reason (voided_at, voided_by, void_reason). Reports exclude voided rows by default and can include them for audit.
- factory_audit_log, punches, allocation events and machine status history are append-only: block UPDATE and DELETE.
- Provide an admin Audit Viewer (filter by user, table, record, date) and a "history" drawer on key records (attendance, allocation, production, batch).
All numbers come from the database through views/RPCs. No static or sample numbers. Filters: date range, department, shift, machine, employee, product category. Respect role scope.

Tiles and charts: total employees; present today; absent today; currently working (checked in, not checked out); department-wise attendance; shift-wise manpower; machines running / idle / under maintenance; machines without operators (an in-service machine with no active operator-role allocation in the current shift); today's total pipe/product production; department-wise and machine-wise production; accepted vs rejected; total mixture batches; total raw material consumed. Define each metric precisely in a metrics note in the report.
Reuse the existing Excel export approach. Choose a PDF approach compatible with the Render free tier (no persistent disk, limited memory) and tell me what you chose. Stream large exports. Reports include title, company name, filters used, generated-by, generated-at (IST), page numbers, and totals.
1. Daily Attendance Register
2. Monthly Attendance Register (employee Ã— day grid with P/A/WO/L/H and totals)
3. Employee Working Hours Report
4. Employee Overtime Report
5. Shift-wise Attendance Report
6. Machine Allocation Report
7. Employee Machine Movement History (every transfer with times and reasons)
8. Department-wise Manpower Report
9. Daily Machine Production Report
10. Shift-wise Production Report
11. Machine-wise Production Report
12. Pipe Rejection Report
13. Mixture Batch Register
14. Raw Material Consumption Report
15. Monthly Factory Production Report
Follow the existing Sudarshan Portal design system and navigation. Add a "Factory" section in the sidebar with: Dashboard, Attendance, Allocation Board, Production, Mixture, Employees, Machines, Shifts, Reports, Import, Audit, Access. Show only the items the user's role may use.

Desktop-first for supervisors; mobile-friendly for attendance and quick production entry. Minimal clicks. Searchable employee pickers. Department, shift and date selectors persisted across screens. Loading skeletons, empty states, error states, success toasts, confirmation dialogs for transfers and voids, optimistic UI only where safe. Reusable components (DepartmentShiftDateBar, EmployeePicker, MachineCard, AllocationBoard, StatusBadge, ReasonDialog, DataTable, ExportMenu).
- Validate on the client for speed, on the backend for security, and in the database as the final authority (CHECKs, FKs, exclusion constraint, triggers).
- Friendly, specific error messages (for example "Ramesh is already on Machine 3 since 09:10. Transfer instead?").
- Transactions for every multi-row operation. Idempotency keys on allocate, transfer, punch import, batch save, stock posting.
- Handle double submits, offline or slow networks, and concurrent supervisors editing the same board.
- All timestamps timestamptz; display in IST; date-only business fields use shift_date.
- Numbered, idempotent SQL files (create ... if not exists, guarded alter), one logical change each, following the repo's migration naming. Include a rollback note per file.
- Never alter an existing table without first listing its dependents (views, functions, policies, code references) and showing me the plan.
- Provide an RLS verification SQL script and a post-migration checklist I can run in the Supabase SQL editor.
- Staging first. Provide backup/restore advice before the first production migration.
- New environment variables listed with purpose and how to generate them. Never commit secrets.
- Feature flag for rollout. Provide a smoke-test URL/RPC that reports module health (configured yes/no, missing items, no secrets).
Use the existing test framework. If there is none, add Vitest for logic/API and a plain SQL test script (or pgTAP if available) for constraints and RLS. Add Playwright end-to-end tests for the critical flows if feasible.

Import
1. Workbook parse produces the expected counts per department (73 rows before dedupe; Coupler vacancies reported not imported).
2. (P) stripped, permanent status set, raw text preserved; "Not specified" stays unspecified.
3. CNC board parsed: machines 2, 9, 10, 13 under maintenance; machine 1 typed "Auto"; "No Operator/Not assigned/Not provided" create nothing.
4. Fuzzy and cross-department duplicates are flagged, never auto-merged.
5. Re-running the import creates zero duplicates.
Attendance 6. Normal day: in, break, break end, out, with correct work/regular/overtime. 7. Late within grace (not late) and beyond grace (late). 8. Night shift crossing midnight stays on the start shift_date with correct totals. 9. Missing check-out â†’ missed-punch flag, correction request, approval, audit entry. 10. Manual entry needs approval; self-approval is rejected. 11. Weekly off, holiday, approved leave statuses. 12. Biometric CSV import is idempotent.

Allocation 13. Assign operator + 2 helpers to a machine. 14. Transfer Operator A from Machine 1 to Machine 4 at 13:00: two rows remain, event logged with reason. 15. Overlap attempt (same employee, two machines, overlapping times) is rejected by the database even if the API check is bypassed. 16. Two supervisors assign the same employee at the same moment: exactly one wins, the other gets a clear error. 17. Absent or not-checked-in employee needs an override reason; without it the save is rejected. 18. Machine under maintenance rejects allocation without override. 19. Supervisor of Extrusion cannot read, write or see CNC allocations (SQL-level test). 20. Auto-close of open allocations at check-out and at shift end. 21. Team-based department allocated to a work area or several machines without errors.

Production 22. Entry with accepted + rejected â‰  total is rejected; rejected > 0 without reason is rejected. 23. Multiple entries per machine per shift; rejection % and per-hour figures correct. 24. Workforce view returns everyone allocated during the production window, with overlap minutes, including a mid-shift transfer. 25. Void with reason hides the row from totals but keeps it in audit.

Mixture 26. Batch with several material lines: total input, output and wastage correct; unit conversion correct. 27. Batch ID generation is unique under concurrent saves. 28. Stock posting happens once; retry and double-click never double-deduct; correction posts a reversal. 29. Negative wastage and over-capacity are handled per the configured rule.

Security, audit, dashboard, reports 30. Role Ã— table Ã— operation matrix test for all five roles. 31. Hard delete attempts fail for every operational table; audit log rejects UPDATE/DELETE. 32. Every state-changing action creates an audit row with user, old/new values and reason. 33. Dashboard numbers equal independent SQL totals on a seeded test database. 34. Each of the 15 reports exports to Excel and PDF with correct filters, totals and IST times, and finishes within Render limits on a month of data. 35. Regression: existing Stock Management, workbook import, Excel reporting, WhatsApp CRM, quotations, KYC, technician registration still work.
For every phase: (a) list files to create/modify, wait for "approved"; (b) implement; (c) migrations + tests; (d) send the section 16 report; (e) wait for my go-ahead.

Phase 1: Inspect existing application and database (section 2). Read-only. Report, ER diagram proposal, conflicts, questions.
- [ ] Inspection report approved by me
Phase 2: Employee, department, machine and shift master data
- [ ] Access tables and role helper functions (minimal, needed for RLS from day one)
- [ ] Master tables, counters, audit trigger, no-delete triggers
- [ ] Workbook import: parser (including CNC board), preview, validation, duplicate decisions, idempotent commit
- [ ] Master data screens with "Needs completion" filter
- [ ] Tests 1 to 5
Phase 3: Attendance management
- [ ] Punches, attendance, breaks, corrections, holidays, weekly off, leave (minimal)
- [ ] Calculation function and shift-window function
- [ ] Check-in/out UI (mobile-friendly), correction and approval flow, biometric CSV import
- [ ] Tests 6 to 12
Phase 4: Supervisor machine allocation and movement history
- [ ] Allocation tables, exclusion constraint, events, transfer RPC, auto-close
- [ ] Allocation board UI, transfer dialog, history drawers
- [ ] Tests 13 to 21
Phase 5: Production management
- [ ] Product specs, entries, constraints, workforce view, calculation views
- [ ] Production entry UI and production listings
- [ ] Tests 22 to 25
Phase 6: Mixture batch and material consumption
- [ ] Raw materials, UoM, recipes (optional), batches, lines, counters
- [ ] Stock integration (only if approved) with idempotent postings and reversals
- [ ] Mixture UI
- [ ] Tests 26 to 29
Phase 7: Dashboards and reporting
- [ ] Dashboard views/RPCs, filters, charts
- [ ] 15 reports with Excel + PDF
- [ ] Tests 33 and 34
Phase 8: Role permissions, audit logs and security
- [ ] Full RLS review, role matrix, access admin screen, Audit Viewer
- [ ] Penetration-style checks: bypass the UI and call the API/RPC as each role
- [ ] Tests 30 to 32
Phase 9: Testing, optimisation and deployment
- [ ] Full regression (test 35), index and query review (EXPLAIN on dashboard and report queries), load check with a realistic month of data
- [ ] Staging deployment, migration run order, rollback plan, go-live checklist, user guide for supervisors (one page each: attendance, allocation, production, mixture)
1. What was built, in plain language, and what is NOT done.
2. Files created/modified (path + one-line reason).
3. Migration files in run order, with the exact SQL I must run, plus rollback notes.
4. New environment variables.
5. Tests added, tests run, results (paste real output), anything failing.
6. Assumptions you made and the Open Questions still pending.
7. A manual test checklist for me.
8. Risks or things that could affect existing modules.
Never claim something works unless you ran it. If you could not run it, say so.
1. Shifts: What are the exact start/end times, grace, break and regular hours of First and Second Shift? Is there a Night Shift or a General/Day shift? Which departments work general hours (Loading CNC, Bundle Loading & Unloading and Office have shift "Not specified")?
2. Overtime: Threshold, minimum overtime, rounding, multiplier, who approves, and whether it differs by shift or department.
3. Weekly off, holidays, leave, half-day: Which day is the weekly off (same for all, or rotating per department/employee)? Who maintains the holiday list? Are half-day or short-leave statuses needed? Is leave balance tracking needed or only "approved leave" marking?
4. Who punches attendance today? Supervisor marking, employee self-service on a phone (do operators and helpers have logins?), or paper then entry by HR? Do you need anti-misuse controls such as location or photo?
5. Biometric device: brand, model, export format, and whether it has an API or only CSV export.
6. Employee ID format (default proposed SEPL-E0001) and whether existing IDs exist. Does "Assigned Department" mean current deployment (temporary loan) while "Department" is the home department?
7. Cross-department loans: can a supervisor borrow an employee from another department for a shift? Who approves?
8. Allocation model for team-based departments: Extrusion's sheet says the shift team handles all 6 machines collectively. Going forward, should supervisors allocate Extrusion staff per machine, to a team/work-area target, or both? Same question for Mixture, Coupler Fitting and Late CNC.
9. Standing roster: do you want the workbook's shift-wise assignments kept as a "default roster" that pre-fills the board (never as history)?
10. CNC board: is "Auto Machine" a machine type, and is "No Operator" on Machine 4 simply no allocation? Is "Under Maintenance" for machines 2, 9, 10, 13 a machine-level status (assumed) or a First-Shift-only note?
11. Duplicates in the workbook: confirm whether Prashantjeet/Prasanthjit Das, Hitesh/Jitesh and shambu/shambu das are the same people or different (the import will ask per case).
12. Production beyond pipes: CNC, Coupler Fitting, Late CNC, Loading CNC and Grinder appear to make couplers, fittings and regrind. Which products and units (pieces, metres, kg) does each department record? Is production per machine in these departments needed, or per work area?
13. Production per hour: accepted per elapsed hour, or total per running hour, and should breakdown/idle time be deducted?
14. Mixture Batch ID and quantity semantics: Is one Batch ID one mixer load, or one run of several loads (the brief has both "Batch ID" and "Number of batches")? Is "Quantity used" per load or the total? Batch ID format (default MIX-000001, fiscal-year scoped or continuous)? Over-capacity: warn or block? Wastage tolerance?
15. Stock integration: Is the existing inventory in this project/database? Do raw materials like PVC resin exist as stock items with units and locations? Should a mixture batch deduct stock automatically, on approval, or not at all? What happens on insufficient stock?
16. Roles: Who are the supervisors per department (CNC lists Shiv Putra and Nirmal, Bundle Loading lists Dilip; are these the system supervisors)? Can one user supervise several departments? Are HR and Viewer scoped by department or company-wide? Is a separate "Production Staff" login needed per department?
17. Back-dating window: how many hours/days may a supervisor back-date an allocation or entry without admin approval?
18. Employment status "Not specified": acceptable to keep as "Not yet specified" until HR completes it?
19. Retention and privacy: how long must attendance and biometric punch data be kept, and who may see employee phone numbers and joining dates?
20. Language: are Hindi or Kannada labels needed in the UI or on printed reports?
BEGIN WITH PHASE 1 NOW. Do not write any code or SQL yet. Produce the inspection report and stop.
