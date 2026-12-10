import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../api.js'
import Icon from '../components/Icon.jsx'
import FactoryPhase4Views from './FactoryPhase4Views.jsx'
import FactoryProductionView from './FactoryProductionView.jsx'
import './factory.css'

const ROLE_OPTIONS = ['admin','supervisor','production_staff','hr_attendance','viewer']
const PRIMARY_ROLES = ['operator','helper','supervisor','staff','other']
const EMPLOYMENT = ['permanent','temporary','contract','unspecified']
const TABS = ['Overview','Live now','Allocation board','Attendance','Employee machine time','Production sheets','Departments','Employees','Machines','Shifts','Workbook import','Access']

function useFactoryApi() {
  return useCallback(async (path, options = {}) => {
    const result = await apiFetch(`/factory${path}`, options)
    return result
  }, [])
}

function Stat({ label, value, note }) {
  return <article className="factory-stat"><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</article>
}

export default function FactoryView() {
  const request = useFactoryApi()
  const [tab, setTab] = useState('Overview')
  const [access, setAccess] = useState(null)
  const [departments, setDepartments] = useState([])
  const [employees, setEmployees] = useState([])
  const [machines, setMachines] = useState([])
  const [shifts, setShifts] = useState([])
  const [roleMappings, setRoleMappings] = useState([])
  const [preview, setPreview] = useState(null)
  const [file, setFile] = useState(null)
  const [decisions, setDecisions] = useState({})
  const [search, setSearch] = useState('')
  const [departmentFilter, setDepartmentFilter] = useState('')
  const [needsCompletion, setNeedsCompletion] = useState(false)
  const [accountRows, setAccountRows] = useState([])
  const [selectedAccount, setSelectedAccount] = useState('')
  const [accessRoles, setAccessRoles] = useState([])
  const [accessDepartments, setAccessDepartments] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [page, setPage] = useState(1)
  const [employeeCount, setEmployeeCount] = useState(0)
  const [machineCount, setMachineCount] = useState(0)

  const loadCore = useCallback(async () => {
    try {
      const [who, dept, shiftRows, mappings] = await Promise.all([
        request('/access'), request('/departments'), request('/shifts'), request('/role-mappings'),
      ])
      setAccess(who)
      setDepartments(dept.data || [])
      setShifts(shiftRows.data || [])
      setRoleMappings(mappings.data || [])
    } catch (err) { setError(err.message || 'Could not load factory setup.') }
  }, [request])

  const loadRows = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), limit: '100' })
      if (departmentFilter) params.set('department_id', departmentFilter)
      if (search.trim()) params.set('search', search.trim())
      if (needsCompletion) params.set('needs_completion', 'true')
      const [employeeData, machineData] = await Promise.all([
        request(`/employees?${params.toString()}`),
        request(`/machines?page=${page}&limit=100${departmentFilter ? `&department_id=${encodeURIComponent(departmentFilter)}` : ''}`),
      ])
      setEmployees(employeeData.data || [])
      setEmployeeCount(employeeData.count || 0)
      setMachines(machineData.data || [])
      setMachineCount(machineData.count || 0)
    } catch (err) { setError(err.message || 'Could not load factory records.') }
  }, [request, page, departmentFilter, search, needsCompletion])

  useEffect(() => { loadCore() }, [loadCore])
  useEffect(() => { loadRows() }, [loadRows])

  useEffect(() => {
    if (tab !== 'Access' || !access?.roles?.includes('admin')) return
    request('/access/users').then((result) => setAccountRows(result.data || [])).catch((err) => setError(err.message))
  }, [tab, access, request])

  const canAdmin = access?.roles?.includes('admin')
  const canEditEmployees = canAdmin || access?.roles?.includes('hr_attendance')
  const importReady = useMemo(() => preview && !preview.unmapped_designations?.length &&
    (preview.duplicate_candidates || []).every((candidate) => ['same','different'].includes(decisions[candidate.id])), [preview, decisions])
  const stats = preview?.counts

  const uploadPreview = async (event) => {
    event.preventDefault()
    if (!file) { setError('Choose the department register workbook first.'); return }
    setBusy(true); setError(''); setNotice(''); setPreview(null)
    try {
      const form = new FormData(); form.append('workbook', file)
      const result = await request('/import/preview', { method: 'POST', body: form })
      setPreview(result); setDecisions({})
      setNotice('Workbook preview is ready. Review the counts, mappings, vacancies, and possible duplicate matches before importing.')
    } catch (err) { setError(err.message || 'Workbook preview failed.') }
    finally { setBusy(false) }
  }

  const commitImport = async () => {
    if (!file || !preview || !importReady) return
    setBusy(true); setError(''); setNotice('')
    try {
      const form = new FormData(); form.append('workbook', file); form.append('file_hash', preview.file_hash); form.append('role_mapping_hash',preview.role_mapping_hash); form.append('decisions', JSON.stringify(decisions))
      const result = await request('/import/commit', { method: 'POST', body: form })
      setNotice(result.already_imported ? 'This workbook was already imported; no duplicate records were created.' : 'Workbook import completed successfully.')
      await loadCore(); await loadRows()
    } catch (err) { setError(err.message || 'Workbook import failed.') }
    finally { setBusy(false) }
  }

  const saveRoleMapping = async (row, primaryRole) => {
    setBusy(true); setError('')
    try {
      const result = await request('/role-mappings', { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({designation:row.designation,primary_role:primaryRole}) })
      setRoleMappings((current)=>current.some((item)=>item.designation_normalized===result.mapping.designation_normalized)
        ? current.map((item)=>item.designation_normalized===result.mapping.designation_normalized?result.mapping:item)
        : [...current,result.mapping].sort((a,b)=>a.designation.localeCompare(b.designation)))
      setPreview(null);setDecisions({})
      setNotice(`Role mapping saved for ${row.designation}. Build a fresh workbook preview to confirm the updated mapping.`)
    } catch(err){setError(err.message)} finally{setBusy(false)}
  }

  const saveEmployeeStatus = async (employee, employmentStatus) => {
    try {
      await request(`/employees/${employee.id}`, { method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({employment_status:employmentStatus}) })
      setEmployees((current)=>current.map((row)=>row.id===employee.id?{...row,employment_status:employmentStatus}:row))
      setNotice(`${employee.full_name}'s employment status was updated.`)
    } catch(err){setError(err.message)}
  }

  const createDepartment = async (event) => {
    event.preventDefault();const formElement=event.currentTarget;const form=new FormData(formElement)
    setBusy(true);setError('')
    try{const result=await request('/departments',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:form.get('name'),sort_order:Number(form.get('sort_order')||0)})});setDepartments((current)=>[...current,result.department].sort((a,b)=>a.sort_order-b.sort_order||a.name.localeCompare(b.name)));formElement.reset();setNotice('Department created.')}
    catch(err){setError(err.message)}finally{setBusy(false)}
  }

  const toggleDepartment = async (department) => {
    try{const result=await request(`/departments/${department.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({active:!department.active})});setDepartments((current)=>current.map((row)=>row.id===department.id?result.department:row));setNotice(`${department.name} ${result.department.active?'activated':'deactivated'}.`)}catch(err){setError(err.message)}
  }

  const createEmployee = async (event) => {
    event.preventDefault();const formElement=event.currentTarget;const form=new FormData(formElement)
    const payload=Object.fromEntries(form.entries())
    setBusy(true);setError('')
    try{const result=await request('/employees',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});setEmployees((current)=>[...current,result.employee]);setEmployeeCount((n)=>n+1);formElement.reset();setNotice(`${result.employee.full_name} added to the employee master.`)}catch(err){setError(err.message)}finally{setBusy(false)}
  }

  const createMachine = async (event) => {
    event.preventDefault();const formElement=event.currentTarget;const form=new FormData(formElement);const raw=Object.fromEntries(form.entries());raw.capacity=raw.capacity===''?null:Number(raw.capacity)
    setBusy(true);setError('')
    try{const result=await request('/machines',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(raw)});setMachines((current)=>[...current,result.machine]);setMachineCount((n)=>n+1);formElement.reset();setNotice('Machine or work area created.')}
    catch(err){setError(err.message)}finally{setBusy(false)}
  }

  const updateMachine = async (machine, patch) => {
    try{const result=await request(`/machines/${machine.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)});setMachines((current)=>current.map((row)=>row.id===machine.id?{...row,...result.machine}:row));setNotice(`${machine.name} updated.`)}catch(err){setError(err.message)}
  }

  const saveShift = async (shift, event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const startTime = form.get('start_time'); const endTime = form.get('end_time')
    const crossesMidnight = startTime > endTime
    const payload = { start_time:startTime, end_time:endTime, crosses_midnight:crossesMidnight }
    for (const field of ['grace_minutes','early_out_tolerance_minutes','break_minutes','regular_minutes']) payload[field] = form.get(field) === '' ? null : Number(form.get(field))
    setBusy(true); setError('')
    try {
      const result = await request(`/shifts/${shift.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})
      setShifts((current)=>current.map((row)=>row.id===shift.id?result.shift:row)); setNotice(`${shift.name} settings saved.`)
    }catch(err){setError(err.message)}finally{setBusy(false)}
  }

  const selectAccount = (userId) => {
    setSelectedAccount(userId)
    const row=accountRows.find((item)=>item.user_id===userId)
    setAccessRoles((row?.roles||[]).filter((role)=>role.active).map((role)=>role.role))
    setAccessDepartments(row?.department_ids||[])
  }

  const saveAccess = async () => {
    if(!selectedAccount)return
    setBusy(true);setError('')
    try{
      await request(`/access/users/${selectedAccount}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({roles:accessRoles,department_ids:accessDepartments})})
      const result=await request('/access/users');setAccountRows(result.data||[]);setNotice('Factory role and department access saved.')
    }catch(err){setError(err.message)}finally{setBusy(false)}
  }

  const changeDecision = (id, value) => setDecisions((current)=>({...current,[id]:value}))

  if (!access?.can_access && access) return <section className="factory-workspace"><div className="panel empty-state-panel"><h2>Factory access needed</h2><p className="muted-copy">Ask a factory administrator to assign you a role and department access.</p></div></section>

  return (
    <div className="factory-workspace">
      <div className="factory-heading"><div><p className="eyebrow">FACTORY ERP</p><h2>Factory operations</h2><p className="muted-copy">Track shift attendance, machine assignments, and employee machine time.</p></div><span className="factory-phase-badge">Phase 4 · Attendance &amp; allocation</span></div>
      {error && <div className="notice error" role="alert">{error}</div>}
      {notice && <div className="notice success" role="status">{notice}</div>}
      <div className="factory-tabs" role="tablist" aria-label="Factory sections">{TABS.filter((item)=>item!=='Access'||canAdmin).filter((item)=>canAdmin||!['Departments','Shifts','Workbook import'].includes(item)).map((item)=><button key={item} type="button" role="tab" aria-selected={tab===item} className={tab===item?'active':''} onClick={()=>setTab(item)}>{item}</button>)}</div>

      {['Live now','Allocation board','Attendance','Employee machine time'].includes(tab)&&<FactoryPhase4Views tab={tab} departments={departments} employees={employees} machines={machines} shifts={shifts} roles={access?.roles||[]} />}
      {tab==='Production sheets'&&<FactoryProductionView departments={departments} machines={machines} shifts={shifts} roles={access?.roles||[]} />}

      {tab==='Overview'&&<>
        <div className="factory-stats"><Stat label="Departments" value={departments.length} note="Register workbook"/><Stat label="Employees" value={employeeCount} note="Imported workforce"/><Stat label="Machines & work areas" value={machineCount} note="Department equipment"/><Stat label="Shifts" value={shifts.length} note="12-hour schedule"/></div>
        <section className="panel factory-panel"><div className="panel-header"><div><p className="eyebrow">SHIFT SCHEDULE</p><h3>12-hour production shifts</h3></div><span className="factory-status status-running">Editable</span></div><div className="factory-shift-summary">{shifts.map((shift)=><article key={shift.id}><strong>{shift.name}</strong><span>{shift.start_time?.slice(0,5)}–{shift.end_time?.slice(0,5)}{shift.crosses_midnight?' · Next day':''}</span><small>Grace, break, regular hours, and overtime are not configured.</small></article>)}</div><p className="muted-copy">Worked-hour reporting will use attendance imported from your future HR software connection. Overtime will not be calculated until its settings are provided.</p></section>
        <section className="factory-next-panel"><Icon name="info"/><div><strong>ERP rollout</strong><p>Phase 2 establishes the roster and machine master. Attendance import, supervisor allocation, material usage, and production entry are separate later phases.</p></div></section>
      </>}

      {tab==='Departments'&&canAdmin&&<section className="panel factory-panel"><div className="panel-header"><div><p className="eyebrow">FACTORY ORGANIZATION</p><h3>Departments</h3><p className="muted-copy">Create departments here or import them from the reviewed register.</p></div></div><form className="factory-create-form" onSubmit={createDepartment}><label>Department name<input name="name" required maxLength="120" placeholder="Department name"/></label><label>Sort order<input name="sort_order" type="number" defaultValue="0"/></label><button className="primary-btn" disabled={busy}>Add department</button></form><div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Department</th><th>Code</th><th>Status</th><th></th></tr></thead><tbody>{departments.map((department)=><tr key={department.id}><td><strong>{department.name}</strong></td><td>{department.code}</td><td>{department.active?'Active':'Inactive'}</td><td><button className="secondary-btn" onClick={()=>toggleDepartment(department)}>{department.active?'Deactivate':'Activate'}</button></td></tr>)}</tbody></table></div></section>}

      {tab==='Employees'&&<section className="panel factory-panel"><div className="panel-header"><div><p className="eyebrow">WORKFORCE MASTER</p><h3>Employees</h3><p className="muted-copy">{employeeCount} records · “Not yet specified” employment status remains unknown until updated.</p></div></div>{canEditEmployees&&<details className="factory-create-details"><summary>Add an employee</summary><form className="factory-create-form" onSubmit={createEmployee}><label>Full name<input name="full_name" required/></label><label>Department<select name="department_id" required><option value="">Choose…</option>{departments.map((d)=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label><label>Designation<input name="designation"/></label><label>Primary role<select name="primary_role" defaultValue="other">{PRIMARY_ROLES.map((role)=><option key={role} value={role}>{role}</option>)}</select></label><label>Employment status<select name="employment_status" defaultValue="unspecified">{EMPLOYMENT.map((status)=><option key={status} value={status}>{status==='unspecified'?'Not yet specified':status}</option>)}</select></label><label>Phone<input name="phone" type="tel"/></label><label>Email<input name="email" type="email"/></label><label>Date of joining<input name="date_of_joining" type="date"/></label><button className="primary-btn" disabled={busy}>Save employee</button></form></details>}<div className="factory-filters"><label>Search employee<input value={search} onChange={(e)=>{setSearch(e.target.value);setPage(1)}} placeholder="Name"/></label><label>Department<select value={departmentFilter} onChange={(e)=>{setDepartmentFilter(e.target.value);setPage(1)}}><option value="">All departments</option>{departments.map((d)=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label><label className="factory-check"><input type="checkbox" checked={needsCompletion} onChange={(e)=>setNeedsCompletion(e.target.checked)}/> Needs completion</label></div><div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Employee</th><th>Department</th><th>Designation</th><th>Primary role</th><th>Employment status</th><th>Workbook source</th></tr></thead><tbody>{employees.map((employee)=><tr key={employee.id}><td><strong>{employee.full_name}</strong><small>{employee.employee_code}</small></td><td>{employee.department_name}</td><td>{employee.designation||'—'}</td><td>{employee.primary_role}</td><td>{canEditEmployees?<select aria-label={`Employment status for ${employee.full_name}`} value={employee.employment_status} onChange={(e)=>saveEmployeeStatus(employee,e.target.value)}>{EMPLOYMENT.map((s)=><option key={s} value={s}>{s==='unspecified'?'Not yet specified':s}</option>)}</select>:employee.employment_status==='unspecified'?'Not yet specified':employee.employment_status}</td><td>{employee.source_sheet} · row {employee.source_row}</td></tr>)}</tbody></table>{!employees.length&&<p className="factory-empty">No employee records match these filters.</p>}</div><div className="factory-pagination"><span>Page {page} · {employeeCount} employees</span><div><button className="secondary-btn" disabled={page<=1} onClick={()=>setPage((n)=>n-1)}>Previous</button><button className="secondary-btn" disabled={page*100>=employeeCount} onClick={()=>setPage((n)=>n+1)}>Next</button></div></div></section>}

      {tab==='Machines'&&<section className="panel factory-panel"><div className="panel-header"><div><p className="eyebrow">MACHINE &amp; WORK AREA MASTER</p><h3>Machines and work areas</h3><p className="muted-copy">{machineCount} records · CNC operator names remain source notes, not historical allocations.</p></div></div>{canAdmin&&<details className="factory-create-details"><summary>Add a machine or work area</summary><form className="factory-create-form" onSubmit={createMachine}><label>Department<select name="department_id" required><option value="">Choose…</option>{departments.map((d)=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label><label>Number / code<input name="machine_no" required/></label><label>Name<input name="name" required/></label><label>Type<input name="machine_type"/></label><label>Kind<select name="kind" defaultValue="machine"><option value="machine">Machine</option><option value="work_area">Work area</option></select></label><label>Capacity<input name="capacity" type="number" min="0" step="0.001"/></label><label>Capacity unit<input name="capacity_unit" placeholder="kg, pcs…"/></label><label>Status<select name="operational_status" defaultValue="not_specified">{['not_specified','running','idle','under_maintenance','breakdown','not_operational'].map((status)=><option key={status} value={status}>{status.replaceAll('_',' ')}</option>)}</select></label><button className="primary-btn" disabled={busy}>Save machine</button></form></details>}<div className="factory-filters"><label>Department<select value={departmentFilter} onChange={(e)=>{setDepartmentFilter(e.target.value);setPage(1)}}><option value="">All departments</option>{departments.map((d)=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label></div><div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Department</th><th>Machine / area</th><th>Type</th><th>Capacity</th><th>Status</th><th>Workbook source</th>{canAdmin&&<th>Active</th>}</tr></thead><tbody>{machines.map((machine)=><tr key={machine.id}><td>{machine.department_name}</td><td><strong>{machine.name}</strong><small>{machine.kind==='work_area'?'Work area':`Machine ${machine.machine_no}`}</small></td><td>{machine.machine_type||'—'}</td><td>{machine.capacity?`${machine.capacity} ${machine.capacity_unit||''}`:'—'}</td><td>{canAdmin?<select value={machine.operational_status} onChange={(e)=>updateMachine(machine,{operational_status:e.target.value})}>{['not_specified','running','idle','under_maintenance','breakdown','not_operational'].map((status)=><option key={status} value={status}>{status.replaceAll('_',' ')}</option>)}</select>:<span className={`factory-status status-${machine.operational_status}`}>{machine.operational_status.replaceAll('_',' ')}</span>}{machine.maintenance_notes&&<small>{machine.maintenance_notes}</small>}</td><td>{machine.source_sheet?`${machine.source_sheet} · row ${machine.source_row}`:'Admin entered'}</td>{canAdmin&&<td><button className="secondary-btn" onClick={()=>updateMachine(machine,{active:!machine.active})}>{machine.active?'Deactivate':'Activate'}</button></td>}</tr>)}</tbody></table>{!machines.length&&<p className="factory-empty">No machine records match this department.</p>}</div><div className="factory-pagination"><span>Page {page} · {machineCount} machines/work areas</span><div><button className="secondary-btn" disabled={page<=1} onClick={()=>setPage((n)=>n-1)}>Previous</button><button className="secondary-btn" disabled={page*100>=machineCount} onClick={()=>setPage((n)=>n+1)}>Next</button></div></div></section>}

      {tab==='Shifts'&&<section className="panel factory-panel"><div className="panel-header"><div><p className="eyebrow">EDITABLE MASTER DATA</p><h3>Shift settings</h3><p className="muted-copy">Business dates belong to the date each shift starts. Keep unset values blank until the company provides them.</p></div></div><div className="factory-shift-forms">{shifts.map((shift)=><form className="factory-shift-form" key={shift.id} onSubmit={(event)=>saveShift(shift,event)}><h4>{shift.name}</h4><div className="factory-form-grid"><label>Start time<input type="time" name="start_time" defaultValue={shift.start_time?.slice(0,5)} required/></label><label>End time<input type="time" name="end_time" defaultValue={shift.end_time?.slice(0,5)} required/></label><label>Late-in tolerance (minutes)<input type="number" min="0" name="grace_minutes" defaultValue={shift.grace_minutes??''} placeholder="Not configured"/></label><label>Early-out tolerance (minutes)<input type="number" min="0" name="early_out_tolerance_minutes" defaultValue={shift.early_out_tolerance_minutes??''} placeholder="Not configured"/></label><label>Break minutes<input type="number" min="0" name="break_minutes" defaultValue={shift.break_minutes??''} placeholder="Not configured"/></label><label>Regular minutes<input type="number" min="1" name="regular_minutes" defaultValue={shift.regular_minutes??''} placeholder="Not configured"/></label></div><p className="muted-copy">Required minutes, late-in tolerance and early-out tolerance drive attendance compliance. Leave any of them blank to keep compliance unset — raw late/early minutes and worked hours are shown without a verdict. Overtime settings are not configured.</p><button className="primary-btn" type="submit" disabled={busy}>Save shift</button></form>)}</div></section>}

      {tab==='Workbook import'&&<div className="factory-import-layout"><section className="panel factory-panel"><div className="panel-header"><div><p className="eyebrow">ROSTER IMPORT</p><h3>Preview department register</h3><p className="muted-copy">Upload the 11-department register. Nothing is saved until you review it and confirm import.</p></div></div><form onSubmit={uploadPreview} className="factory-upload-form"><label>Excel workbook (.xlsx)<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e)=>{setFile(e.target.files?.[0]||null);setPreview(null)}}/></label><span className="muted-copy">{file?.name||'No workbook selected'} · maximum 10 MB</span><button className="primary-btn" disabled={busy||!file}><Icon name="upload" size={16}/>{busy?'Reading workbook…':'Build import preview'}</button></form></section>
        {preview&&<>
          <section className="factory-stats"><Stat label="Departments" value={stats.departments}/><Stat label="Machines / work areas" value={stats.machines}/><Stat label="Named employee rows" value={stats.named_employee_rows} note={`${stats.permanent} permanent · ${stats.unspecified_employment} unspecified`}/><Stat label="Vacancies" value={stats.vacancies} note="Shown, not imported as people"/></section>
          <section className="panel factory-panel"><div className="panel-header"><div><p className="eyebrow">REVIEW REQUIRED</p><h3>Import checks</h3></div><span className={`status-badge ${importReady?'success':'warning'}`}>{importReady?'Ready to confirm':'Review required'}</span></div>
            {(preview.warnings||[]).map((warning)=><div className="factory-warning" key={warning}><Icon name="alert" size={16}/>{warning}</div>)}
            <div className="factory-preview-columns"><div><h4>Departments</h4><ul>{preview.departments.map((d)=><li key={d.code}>{d.name}</li>)}</ul></div><div><h4>CNC board</h4><p>{preview.cnc_board.machine_count} machines · maintenance: {preview.cnc_board.under_maintenance.join(', ')||'none'} · auto type: {preview.cnc_board.auto_machines.join(', ')||'none'}</p><small>“No Operator”, “Not assigned”, and “Not provided” create no employees or machine status.</small></div></div>
            <div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Designation</th><th>Mapped primary role</th><th>Action</th></tr></thead><tbody>{[...roleMappings,...preview.unmapped_designations.filter((name)=>!roleMappings.some((row)=>row.designation_normalized===name.trim().toLocaleLowerCase('en-IN').replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' '))).map((designation)=>({designation,designation_normalized:designation.trim().toLocaleLowerCase('en-IN'),primary_role:'other'}))].map((row)=><tr key={row.designation_normalized}><td>{row.designation}</td><td><select value={row.primary_role} onChange={(e)=>saveRoleMapping(row,e.target.value)}>{PRIMARY_ROLES.map((role)=><option key={role} value={role}>{role}</option>)}</select></td><td><span className="factory-status status-running">Editable mapping</span></td></tr>)}</tbody></table></div>
            {!!preview.unspecified_shifts.length&&<details className="factory-details"><summary>{preview.unspecified_shifts.length} rows have no shift assigned</summary><ul>{preview.unspecified_shifts.map((row)=><li key={`${row.source_sheet}:${row.source_row}`}>{row.name} · {row.department} · {row.source_sheet} row {row.source_row}</li>)}</ul></details>}
            {!!preview.vacancies.length&&<details className="factory-details"><summary>{preview.vacancies.length} vacancy rows will be skipped as employees</summary><ul>{preview.vacancies.map((row)=><li key={`${row.source_sheet}:${row.source_row}`}>{row.source_sheet} · {row.designation} · row {row.source_row}</li>)}</ul></details>}
            {!!preview.duplicate_candidates.length&&<div className="factory-duplicate-list"><h4>Possible duplicate names · choose for every match</h4>{preview.duplicate_candidates.map((candidate)=><article className="factory-duplicate" key={candidate.id}><div><strong>{candidate.message}</strong><p>{candidate.rows.map((row)=>`${row.full_name} · ${row.department_name} · ${row.source_sheet} row ${row.source_row}`).join(' ↔ ')}{candidate.existing_employee&&` ↔ Existing ${candidate.existing_employee.employee_code} · ${candidate.existing_employee.full_name}`}</p></div><label>Decision<select value={decisions[candidate.id]||''} onChange={(e)=>changeDecision(candidate.id,e.target.value)}><option value="">Choose…</option><option value="same">Same person</option><option value="different">Different people</option></select></label></article>)}</div>}
            <div className="factory-confirm-row"><span>{preview.already_imported?'This exact workbook was previously imported.':`${preview.file_hash.slice(0,12)}… · reviewed workbook is re-parsed at commit`}</span><button className="primary-btn" onClick={commitImport} disabled={busy||preview.already_imported||!importReady}>{preview.already_imported?'Already imported':busy?'Importing…':'Confirm and import roster'}</button></div>
          </section>
        </>}
      </div>}

      {tab==='Access'&&canAdmin&&<section className="panel factory-panel"><div className="panel-header"><div><p className="eyebrow">FACTORY ROLE SCOPE</p><h3>Grant factory access</h3><p className="muted-copy">Supervisors and other non-admin roles must have department grants. Admins can access all departments.</p></div></div><div className="factory-access-editor"><label>Portal account<select value={selectedAccount} onChange={(e)=>selectAccount(e.target.value)}><option value="">Choose an account…</option>{accountRows.map((row)=><option key={row.user_id} value={row.user_id}>{row.email}</option>)}</select></label>{selectedAccount&&<><fieldset><legend>Factory roles</legend>{ROLE_OPTIONS.map((role)=><label className="factory-check" key={role}><input type="checkbox" checked={accessRoles.includes(role)} disabled={role==='admin'&&!access?.super_admin} onChange={(e)=>setAccessRoles((current)=>e.target.checked?[...new Set([...current,role])]:current.filter((item)=>item!==role))}/>{role}</label>)}</fieldset><fieldset><legend>Department access</legend>{departments.map((dept)=><label className="factory-check" key={dept.id}><input type="checkbox" checked={accessDepartments.includes(dept.id)} onChange={(e)=>setAccessDepartments((current)=>e.target.checked?[...new Set([...current,dept.id])]:current.filter((id)=>id!==dept.id))}/>{dept.name}</label>)}</fieldset><button type="button" className="primary-btn" disabled={busy} onClick={saveAccess}>Save access</button></>}</div></section>}
    </div>
  )
}
