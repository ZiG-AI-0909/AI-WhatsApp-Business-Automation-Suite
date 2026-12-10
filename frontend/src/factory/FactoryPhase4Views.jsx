import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch, apiFetchRaw } from '../api.js'
import { AttendanceHistory, LiveShiftPanel } from './FactoryAttendanceViews.jsx'

const IST = 'Asia/Kolkata'
const fmtTime = (value) => value ? new Intl.DateTimeFormat('en-IN', { timeZone: IST, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—'
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date())
const hours = (minutes) => minutes == null ? '—' : `${(Number(minutes) / 60).toFixed(2)} h`

async function call(path, options) {
  const result = await apiFetch(path, options)
  return result
}

function Filters({ departments, shifts, department, setDepartment, shift, setShift, date, setDate }) {
  return <div className="factory-filters"><label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label><label>Shift<select value={shift} onChange={(e) => setShift(e.target.value)}><option value="">Choose shift</option>{shifts.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label><label>Department<select value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">All accessible departments</option>{departments.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label></div>
}

function AttendanceView({ departments, employees, canEdit }) {
  const [preview, setPreview] = useState(null)
  const [rows, setRows] = useState([])
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [employee, setEmployee] = useState('')
  const [direction, setDirection] = useState('in')
  const [punchedAt, setPunchedAt] = useState('')
  const [department, setDepartment] = useState('')
  const load = useCallback(async () => {
    try { const result = await call(`/factory/attendance?department_id=${encodeURIComponent(department)}`); setRows(result.data || []); setError('') } catch (e) { setError(e.message) }
  }, [department])
  useEffect(() => { load() }, [load])
  const previewCsv = async (event) => {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    try { const form = new FormData(); form.append('csv', file); if (department) form.append('department_id', department); const result = await call('/factory/attendance/csv/preview', { method: 'POST', body: form }); setPreview(result) }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const confirmCsv = async () => {
    setBusy(true); setError('')
    try { const form = new FormData(); form.append('csv', file); form.append('import_key', preview.import_key); if (department) form.append('department_id', department); const result = await call('/factory/attendance/csv/confirm', { method: 'POST', body: form }); setMessage(`Imported ${result.imported_count ?? 0} punches; skipped ${result.skipped_count ?? 0} duplicates.`); setPreview(null); await load() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const addManual = async (event) => {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    try { await call('/factory/attendance/manual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employee_id: employee, direction, punched_at: new Date(punchedAt).toISOString(), reason: 'Manual attendance correction' }) }); setMessage('Punch recorded.'); setEmployee(''); setPunchedAt(''); await load() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return <section className="panel factory-panel"><header className="panel-header"><div><p className="eyebrow">SHIFT ATTENDANCE</p><h3>Attendance and punch imports</h3><p className="muted-copy">Vendor-neutral CSV adapter. HR system integrations can implement the same normalized punch interface later.</p></div></header>
    {error && <div className="factory-warning" role="alert">{error}</div>}{message && <p className="factory-success" role="status">{message}</p>}
    {canEdit && <><form className="factory-upload-form" onSubmit={previewCsv}><label>CSV punch file<input type="file" accept=".csv,text/csv" required onChange={(e) => setFile(e.target.files?.[0] || null)} /></label><button className="primary-btn" disabled={busy || !file}>Preview CSV</button></form><p className="muted-copy">Columns: employee_code, punched_at, direction (in/out), optional source_event_id. Use an IST timestamp like 2026-12-09 06:02 or an ISO timestamp with timezone.</p>
    {preview && <div className="factory-table-wrap"><div className="factory-confirm-row"><span>{preview.valid_count} valid · {preview.invalid_count} invalid · {preview.source_name}</span><button className="primary-btn" disabled={busy || preview.invalid_count > 0} onClick={confirmCsv}>Confirm import</button></div><table className="factory-table"><thead><tr><th>Row</th><th>Employee</th><th>Time</th><th>Direction</th><th>Review</th></tr></thead><tbody>{preview.data.map((row) => <tr key={row.row_number}><td>{row.row_number}</td><td>{row.employee_name || row.employee_code}</td><td>{row.normalized_punched_at ? fmtTime(row.normalized_punched_at) : row.punched_at}</td><td>{row.direction || '—'}</td><td>{row.errors.join(', ') || 'Ready'}</td></tr>)}</tbody></table></div>}
    <details className="factory-create-details"><summary>Add a manual punch</summary><form className="factory-create-form" onSubmit={addManual}><label>Employee<select value={employee} onChange={(e) => setEmployee(e.target.value)} required><option value="">Choose…</option>{employees.filter((item) => ['operator', 'helper'].includes(item.primary_role)).map((item) => <option key={item.id} value={item.id}>{item.full_name} · {item.employee_code}</option>)}</select></label><label>Direction<select value={direction} onChange={(e) => setDirection(e.target.value)}><option value="in">IN</option><option value="out">OUT</option></select></label><label>Punch time<input type="datetime-local" value={punchedAt} onChange={(e) => setPunchedAt(e.target.value)} required /></label><button className="primary-btn" disabled={busy}>Save punch</button></form></details></>}
    <div className="factory-filters"><label>Department<select value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">All accessible departments</option>{departments.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label><button className="secondary-btn" onClick={load}>Refresh attendance</button></div>
    <div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Employee</th><th>Shift</th><th>Shift date</th><th>First IN (IST)</th><th>Last OUT (IST)</th><th>Worked</th><th>Status</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.employee?.full_name}</strong><small>{row.employee?.employee_code}</small></td><td>{row.shift?.name}</td><td>{row.shift_date}</td><td>{fmtTime(row.first_in_at)}</td><td>{fmtTime(row.last_out_at)}</td><td>{hours(row.worked_minutes)}</td><td>{row.attendance_status?.replaceAll('_', ' ')}</td></tr>)}</tbody></table>{!rows.length && <p className="factory-empty">No shift attendance found.</p>}</div>
  </section>
}

function AllocationBoard({ departments, employees, machines, shifts, canAssign }) {
  const [date, setDate] = useState(todayIST()); const [shift, setShift] = useState(''); const [department, setDepartment] = useState(''); const [board, setBoard] = useState(null); const [selectedEmployee, setSelectedEmployee] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [history, setHistory] = useState(null); const [transferDialog, setTransferDialog] = useState(null); const [transferDestination, setTransferDestination] = useState(''); const [transferTime, setTransferTime] = useState(''); const [transferReason, setTransferReason] = useState(''); const [transferOverride, setTransferOverride] = useState('')
  useEffect(() => { if (!shift && shifts.length) setShift(shifts.find((item) => item.code === 'FIRST')?.id || shifts[0].id) }, [shift, shifts])
  const load = useCallback(async () => { if (!shift) return; try { const params = new URLSearchParams({ shift_date: date, shift_id: shift }); if (department) params.set('department_id', department); const result = await call(`/factory/allocations/board?${params}`); setBoard(result.data); setError('') } catch (e) { setError(e.message) } }, [date, shift, department])
  useEffect(() => { load() }, [load])
  const assign = async (machine, assignedRole) => {
    if (!selectedEmployee) { setError('Select a present employee first.'); return }
    const person = (board?.employees || employees).find((item) => item.id === selectedEmployee)
    const targetDept = department || person?.department_id
    const machineTarget = machine.kind === 'work_area' ? { work_area_id: machine.id } : { machine_id: machine.id }
    const reason = window.prompt('Assignment reason (optional):', 'Shift allocation') || ''
    const overrideReason = window.prompt('Override reason if employee is not present or machine needs override (otherwise leave blank):', '') || ''
    setBusy(true); setError('')
    try { await call('/factory/allocations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...machineTarget, employee_id: selectedEmployee, department_id: targetDept, shift_id: shift, shift_date: date, assigned_role: assignedRole, start_at: new Date().toISOString(), reason, override_reason: overrideReason }) }); setSelectedEmployee(''); await load() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const openTransfer = (allocation) => { setTransferDialog(allocation); setTransferDestination(''); setTransferTime(new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)); setTransferReason(''); setTransferOverride('') }
  const transfer = async (event) => {
    event.preventDefault()
    const allocation = transferDialog
    const machine = (board?.machines || []).find((item) => item.id === transferDestination)
    if (!machine || !transferReason.trim() || !transferTime) return
    setBusy(true); setError('')
    try { await call('/factory/allocations/transfer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ employee_id: allocation.employee_id, department_id: allocation.department_id, ...(machine.kind === 'work_area' ? { work_area_id: machine.id } : { machine_id: machine.id }), transfer_at: new Date(transferTime).toISOString(), reason: transferReason.trim(), override_reason: transferOverride.trim(), idempotency_key: crypto.randomUUID() }) }); setTransferDialog(null); await load() }
    catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const endAllocation = async (id) => { try { await call(`/factory/allocations/${id}/end`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ end_at: new Date().toISOString(), reason: 'Ended from allocation board' }) }); await load() } catch (e) { setError(e.message) } }
  const openHistory = async (filter = {}) => { try { const params = new URLSearchParams(); if (department) params.set('department_id', department); if (filter.machine_id) params.set('machine_id', filter.machine_id); if (filter.employee_id) params.set('employee_id', filter.employee_id); const result = await call(`/factory/allocations/history?${params}`); setHistory(result.data || []) } catch (e) { setError(e.message) } }
  const visiblePeople = board?.present_unassigned || []
  const selectedPerson = (board?.employees || employees).find((item) => item.id === selectedEmployee)
  return <section className="panel factory-panel"><header className="panel-header"><div><p className="eyebrow">SUPERVISOR WORKSPACE</p><h3>Machine allocation board</h3><p className="muted-copy">Assign people only when present; transfers keep a timestamped allocation history.</p></div><button className="secondary-btn" onClick={openHistory}>History</button></header><Filters {...{ departments, shifts, department, setDepartment, shift, setShift, date, setDate }} />{error && <div className="factory-warning" role="alert">{error}</div>}
    <div className="factory-live-grid"><section><h4>Machines and work areas</h4><div className="factory-machine-cards">{(board?.machines || []).map((machine) => <article className="factory-live-card" key={machine.id}><header><strong>{machine.machine_no} · {machine.name}</strong><span className={`factory-status status-${machine.operational_status}`}>{machine.operational_status.replaceAll('_', ' ')}</span></header><p>Shift: {shifts.find((item) => item.id === shift)?.name} · Start {fmtTime(machine.allocations[0]?.start_at)}</p><div><strong>Operator:</strong> {machine.operator?.employee?.full_name || 'Not assigned'}</div><div><strong>Helpers:</strong> {machine.helpers.map((row) => row.employee?.full_name).filter(Boolean).join(', ') || 'None'}</div><button className="secondary-btn" onClick={() => openHistory({ machine_id: machine.id })}>Machine history</button>{machine.allocations.map((row) => <div className="factory-allocation-row" key={row.id}><span>{row.employee?.full_name} · {row.assigned_role} · {fmtTime(row.start_at)}{row.end_at ? ` – ${fmtTime(row.end_at)}` : ' · Active'}</span><span><button className="secondary-btn" onClick={() => openHistory({ employee_id: row.employee_id })}>Employee history</button>{canAssign && !row.end_at && <><button className="secondary-btn" onClick={() => openTransfer(row)}>Transfer</button><button className="secondary-btn" onClick={() => endAllocation(row.id)}>End</button></>}</span></div>)}{canAssign && selectedPerson && <div className="factory-action-row">{selectedPerson.primary_role === 'operator' && <button className="primary-btn" disabled={busy} onClick={() => assign(machine, 'operator')}>Assign as operator</button>}{selectedPerson.primary_role === 'helper' && <button className="secondary-btn" disabled={busy} onClick={() => assign(machine, 'helper')}>Assign as helper</button>}</div>}</article>)}</div>{!board?.machines?.length && <p className="factory-empty">No active machines in this department.</p>}</section><aside className="factory-unassigned"><h4>Present, not assigned</h4>{canAssign && <label>Select employee<select value={selectedEmployee} onChange={(e) => setSelectedEmployee(e.target.value)}><option value="">Choose…</option><optgroup label="Present, unassigned">{visiblePeople.map((item) => <option key={item.id} value={item.id}>{item.full_name} · {item.primary_role}</option>)}</optgroup><optgroup label="Other active employees · override reason required">{(board?.employees || []).filter((item) => ['operator', 'helper'].includes(item.primary_role) && !visiblePeople.some((present) => present.id === item.id)).map((item) => <option key={item.id} value={item.id}>{item.full_name} · {item.primary_role}</option>)}</optgroup></select></label>}{visiblePeople.map((person) => <button key={person.id} className={`factory-person-choice ${selectedEmployee === person.id ? 'selected' : ''}`} onClick={() => setSelectedEmployee(person.id)}><strong>{person.full_name}</strong><small>{person.primary_role} · in {fmtTime(person.checked_in_at)}</small></button>)}{!visiblePeople.length && <p className="muted-copy">No present unassigned employees for this shift.</p>}</aside></div>
    {transferDialog && <div className="factory-modal-backdrop" role="presentation"><form className="panel factory-transfer-dialog" onSubmit={transfer}><h4>Transfer {transferDialog.employee?.full_name}</h4><label>Destination<select required value={transferDestination} onChange={(e) => setTransferDestination(e.target.value)}><option value="">Choose machine or work area</option>{(board?.machines || []).filter((item) => item.id !== (transferDialog.machine_id || transferDialog.work_area_id)).map((item) => <option value={item.id} key={item.id}>{item.machine_no} · {item.name}</option>)}</select></label><label>Transfer time (IST)<input type="datetime-local" required value={transferTime} onChange={(e) => setTransferTime(e.target.value)} /></label><label>Reason<input required minLength="3" value={transferReason} onChange={(e) => setTransferReason(e.target.value)} /></label><label>Override reason (required for an absent person or maintenance/breakdown machine)<input value={transferOverride} onChange={(e) => setTransferOverride(e.target.value)} /></label><div className="factory-action-row"><button className="primary-btn" disabled={busy}>Confirm transfer</button><button type="button" className="secondary-btn" onClick={() => setTransferDialog(null)}>Cancel</button></div></form></div>}
    {history && <div className="factory-history-drawer"><button className="secondary-btn" onClick={() => setHistory(null)}>Close history</button><h4>Allocation history</h4>{history.map((item) => <p key={item.id}><strong>{item.employee_name}</strong> · {item.event_type} · {fmtTime(item.occurred_at)} · {item.reason || 'No reason'}</p>)}</div>}
  </section>
}

function MachineTimeReport({ departments, shifts, machines, employees }) {
  const [date, setDate] = useState(todayIST()); const [to, setTo] = useState(todayIST()); const [department, setDepartment] = useState(''); const [shift, setShift] = useState(''); const [machine, setMachine] = useState(''); const [employee, setEmployee] = useState(''); const [data, setData] = useState(null); const [error, setError] = useState('')
  const query = useMemo(() => { const p = new URLSearchParams({ from: date, to }); if (department) p.set('department_id', department); if (shift) p.set('shift_id', shift); if (machine) p.set('machine_id', machine); if (employee) p.set('employee_id', employee); return p.toString() }, [date, to, department, shift, machine, employee])
  const load = useCallback(async () => { try { const result = await call(`/factory/reports/employee-machine-time?${query}`); setData(result.data); setError('') } catch (e) { setError(e.message) } }, [query])
  useEffect(() => { load() }, [load])
  const exportExcel = async () => { try { const response = await apiFetchRaw(`/factory/reports/employee-machine-time.xlsx?${query}`); if (!response.ok) throw new Error('Excel export failed'); const blob = await response.blob(); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `employee-machine-time-${date}-${to}.xlsx`; a.click(); URL.revokeObjectURL(url) } catch (e) { setError(e.message) } }
  return <section className="panel factory-panel"><header className="panel-header"><div><p className="eyebrow">WORKED HOURS</p><h3>Employee machine time</h3><p className="muted-copy">Machine duration is clipped to attendance in/out when both punches exist; records without attendance are flagged.</p></div><button className="primary-btn" onClick={exportExcel}>Export Excel</button></header>{error && <div className="factory-warning" role="alert">{error}</div>}<div className="factory-filters"><label>From<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label><label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label><label>Department<select value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">All departments</option>{departments.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label><label>Shift<select value={shift} onChange={(e) => setShift(e.target.value)}><option value="">All shifts</option>{shifts.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label><label>Machine<select value={machine} onChange={(e) => setMachine(e.target.value)}><option value="">All machines</option>{machines.map((item) => <option value={item.id} key={item.id}>{item.machine_no} · {item.name}</option>)}</select></label><label>Employee<select value={employee} onChange={(e) => setEmployee(e.target.value)}><option value="">All employees</option>{employees.filter((item) => ['operator', 'helper'].includes(item.primary_role)).map((item) => <option value={item.id} key={item.id}>{item.full_name}</option>)}</select></label></div><div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Employee</th><th>Date / shift</th><th>Machine</th><th>Role</th><th>Start / end (IST)</th><th>Machine time</th><th>Total machine</th><th>Present</th><th>Unassigned</th><th>Worked with</th></tr></thead><tbody>{(data?.rows || []).map((row) => <tr key={row.id}><td><strong>{row.employee?.full_name}</strong><small>{row.employee?.employee_code}{row.no_attendance ? ' · No attendance' : ''}</small></td><td>{row.shift_date}<small>{row.shift?.name}</small></td><td>{row.machine?.name || row.machine?.machine_no}</td><td>{row.assigned_role}</td><td>{fmtTime(row.clipped_start_at)}<small>{fmtTime(row.clipped_end_at)}</small></td><td>{hours(row.minutes)}</td><td>{hours(row.total_machine_minutes)}</td><td>{hours(row.total_present_minutes)}</td><td>{hours(row.unassigned_minutes)}</td><td>{row.operators_helped?.join(', ') || '—'}</td></tr>)}</tbody></table>{!data?.rows?.length && <p className="factory-empty">No machine allocations match the selected filters.</p>}</div><p className="muted-copy">Machine-wise view: filter by a machine to see its shift assignments. Time displays and exported timestamps use Asia/Kolkata.</p></section>
}

export default function FactoryPhase4Views({ tab, departments, employees, machines, shifts, roles = [] }) {
  const canAdmin = roles.includes('admin')
  if (tab === 'Attendance') return <><AttendanceHistory departments={departments} employees={employees} shifts={shifts} /><AttendanceView departments={departments} employees={employees} canEdit={canAdmin || roles.includes('hr_attendance')} /></>
  if (tab === 'Allocation board') return <AllocationBoard departments={departments} employees={employees} machines={machines} shifts={shifts} canAssign={canAdmin || roles.includes('supervisor')} />
  if (tab === 'Employee machine time') return <MachineTimeReport departments={departments} shifts={shifts} machines={machines} employees={employees} />
  if (tab === 'Live now') return <LiveShiftPanel departments={departments} canAdmin={canAdmin} />
  return null
}
