import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch, apiFetchRaw } from '../api.js'

const IST = 'Asia/Kolkata'
const fmtTime = (value) => value ? new Intl.DateTimeFormat('en-IN', { timeZone: IST, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—'
const fmtClock = (value) => value ? new Intl.DateTimeFormat('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(value)) : '—'
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date())
const hours = (minutes) => minutes == null ? '—' : `${(Number(minutes) / 60).toFixed(2)} h`
const duration = (minutes) => {
  if (minutes == null) return '—'
  const total = Math.max(0, Math.round(Number(minutes)))
  return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`
}
const label = (status) => status ? status.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase()) : 'Rules not configured'
const localInput = (value) => value ? new Date(value).toLocaleString('sv-SE', { timeZone: IST }).slice(0, 16).replace(' ', 'T') : ''
const istIso = (value) => value ? new Date(`${value}:00+05:30`).toISOString() : null

const STATUS_OPTIONS = ['full_shift', 'late_arrival', 'left_early', 'short_hours', 'extra_hours', 'missed_punch', 'absent']

function StatusBadge({ status, configured = true }) {
  if (!status) return <span className="factory-status status-not_specified">Not configured</span>
  const tone = status === 'absent' ? 'danger' : status === 'missed_punch' ? 'warning' : ['late_arrival', 'left_early', 'short_hours'].includes(status) ? 'warning' : status === 'extra_hours' ? 'info' : 'success'
  return <span className={`factory-status factory-compliance status-${tone}`}>{configured ? label(status) : 'Recorded'}</span>
}

export function LiveShiftPanel({ departments, canAdmin }) {
  const [data, setData] = useState(null)
  const [department, setDepartment] = useState('')
  const [machine, setMachine] = useState('')
  const [cutoff, setCutoff] = useState(60)
  const [staleMinutes, setStaleMinutes] = useState(120)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')

  const load = useCallback(async () => {
    try {
      const result = await apiFetch(`/factory/attendance/live${department ? `?department_id=${encodeURIComponent(department)}` : ''}`)
      setData(result.data)
      setCutoff(result.data.cutoff_minutes)
      setStaleMinutes(result.data.sync_stale_minutes ?? 120)
      setError('')
    } catch (e) { setError(e.message) }
  }, [department])
  useEffect(() => { load(); const timer = window.setInterval(load, 30000); return () => window.clearInterval(timer) }, [load])

  const saveSettings = async (event) => {
    event.preventDefault()
    try {
      await apiFetch('/factory/attendance/live-settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ missed_punch_cutoff_minutes: Number(cutoff), hr_sync_stale_minutes: Number(staleMinutes) }) })
      setSaved('Live settings saved.'); await load()
    } catch (e) { setError(e.message) }
  }

  const currentPeople = (data?.people || []).filter((person) => person.attendance_status === 'working' && (!machine || person.machine?.id === machine))
  const machineRows = (data?.machines || []).filter((item) => !machine || item.id === machine)
  const latePeople = currentPeople.filter((person) => person.is_late)
  return <section className="panel factory-panel">
    <header className="panel-header"><div><p className="eyebrow">CURRENT PRODUCTION SHIFT</p><h3>Live now</h3><p className="muted-copy">{data?.shift?.name || 'Loading shift'} · shift date {data?.shift_date || '—'} · refreshes every 30 seconds{data?.last_sync_at ? ` · last HR punch ${fmtTime(data.last_sync_at)}` : ''}</p></div><button className="secondary-btn" onClick={load}>Refresh</button></header>
    {error && <div className="factory-warning" role="alert">{error}</div>}{saved && <p className="factory-success" role="status">{saved}</p>}
    {data?.sync_stale && <div className="factory-warning" role="alert">No punch has arrived for over {data.sync_stale_minutes} minutes. Last sync: {data.last_sync_at ? fmtTime(data.last_sync_at) : 'no punches recorded'}. Check the HR connection.</div>}
    {data && data.rules_configured === false && <div className="notice info">Compliance rules not configured. Late, early and worked times are shown without a pass/fail verdict until the shift settings are completed.</div>}
    <div className="factory-stats">
      <article className="factory-stat"><span>Present now</span><strong>{data?.present_now ?? '—'}</strong></article>
      <article className="factory-stat"><span>Late arrivals</span><strong>{latePeople.length}</strong></article>
      <article className="factory-stat"><span>Not arrived yet</span><strong>{data?.not_arrived?.length ?? 0}</strong></article>
      <article className="factory-stat"><span>Missed punch</span><strong>{data?.missed_punch ?? 0}</strong></article>
      <article className="factory-stat"><span>Awaiting OUT</span><strong>{data?.awaiting_punch ?? 0}</strong></article>
      <article className="factory-stat"><span>Running without operator</span><strong>{data?.running_without_operator ?? '—'}</strong></article>
    </div>
    <div className="factory-filters">
      <label>Department<select value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">All accessible departments</option>{departments.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
      <label>Machine<select value={machine} onChange={(e) => setMachine(e.target.value)}><option value="">All machines</option>{(data?.machines || []).map((item) => <option value={item.id} key={item.id}>{item.machine_no} · {item.name}</option>)}</select></label>
    </div>
    {canAdmin && <form className="factory-form-grid factory-live-settings" onSubmit={saveSettings}>
      <label>Missed punch cut-off (minutes)<input type="number" min="0" max="1440" value={cutoff} onChange={(e) => setCutoff(e.target.value)} /></label>
      <label>Warn if no HR sync for (minutes)<input type="number" min="0" max="1440" value={staleMinutes} onChange={(e) => setStaleMinutes(e.target.value)} /></label>
      <button className="secondary-btn">Save live settings</button>
    </form>}

    <div className="factory-live-grid">
      <section><h4>Working now</h4><div className="factory-table-wrap"><table className="factory-table factory-live-table"><thead><tr><th>Employee</th><th>IN (IST)</th><th>Worked so far</th><th>Expected finish</th><th>Remaining</th><th>Arrival</th><th>Machine</th></tr></thead><tbody>
        {currentPeople.map((person) => <tr key={person.id} className={person.is_late ? 'factory-late-row' : ''}>
          <td><strong>{person.full_name}</strong><small>{person.primary_role} · {person.employee_code}</small></td>
          <td>{fmtClock(person.checked_in_at)}</td>
          <td>{duration(person.worked_minutes)}</td>
          <td>{fmtClock(person.expected_finish_at)}</td>
          <td>{person.minutes_overdue ? <span className="factory-overdue">{duration(person.minutes_overdue)} overdue</span> : duration(person.minutes_remaining)}</td>
          <td>{person.is_late ? <span className="factory-status status-warning">Late {person.late_minutes}m</span> : person.is_late === null ? <span className="muted-copy">{person.late_minutes}m late</span> : <span className="factory-status status-success">On time</span>}</td>
          <td>{person.machine ? `${person.machine.machine_no} · ${duration(person.machine.elapsed_minutes)}` : 'Unassigned'}</td>
        </tr>)}
      </tbody></table>{!currentPeople.length && <p className="factory-empty">No one is currently on the selected shift.</p>}</div></section>

      <aside className="factory-unassigned">
        <h4>Not arrived yet</h4>
        {(data?.not_arrived || []).map((person) => <article className="factory-person-choice" key={person.id}><strong>{person.full_name}</strong><small>{person.employee_code} · expected start {fmtClock(person.expected_start_at)}</small><small className="factory-overdue">No IN punch · {duration(person.late_minutes)} since shift start</small></article>)}
        {!data?.not_arrived?.length && <p className="muted-copy">Everyone on the roster has punched in for this shift.</p>}
        <h4>Punch pending</h4>{(data?.people || []).filter((person) => person.attendance_status === 'awaiting_punch').map((person) => <article className="factory-person-choice" key={person.id}><strong>{person.full_name}</strong><small>{person.shift?.name} ended · OUT not received · cut-off in effect</small></article>)}
        <h4>Missed punch</h4>{(data?.people || []).filter((person) => person.attendance_status === 'missed_punch').map((person) => <article className="factory-person-choice" key={person.id}><strong>{person.full_name}</strong><small>Shift ended {fmtClock(person.expected_finish_at)} · no OUT punch</small></article>)}
      </aside>
    </div>

    <section><h4>By machine and department</h4><div className="factory-machine-cards">{machineRows.map((item) => <article className="factory-live-card" key={item.id}><header><strong>{item.machine_no} · {item.name}</strong><span className={`factory-status status-${item.operational_status}`}>{item.operational_status.replaceAll('_', ' ')}</span></header><p>{departments.find((dept) => dept.id === item.department_id)?.name || 'Department'}{!item.people.length ? ' · No active allocation' : ''}</p>{item.people.map((person) => <p key={person.id}><strong>{person.full_name}</strong> · {person.primary_role} · IN {fmtClock(person.checked_in_at)} · {duration(person.worked_minutes)} worked · machine {duration(person.machine.elapsed_minutes)}</p>)}</article>)}{!machineRows.length && <p className="factory-empty">No machines match the selected filter.</p>}</div></section>
  </section>
}

export function AttendanceHistory({ departments, employees, shifts }) {
  const [from, setFrom] = useState(todayIST())
  const [to, setTo] = useState(todayIST())
  const [department, setDepartment] = useState('')
  const [shift, setShift] = useState('')
  const [employee, setEmployee] = useState('')
  const [status, setStatus] = useState('')
  const [rows, setRows] = useState([])
  const [rulesConfigured, setRulesConfigured] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [monthEmployee, setMonthEmployee] = useState('')
  const [month, setMonth] = useState(todayIST().slice(0, 7))
  const [monthData, setMonthData] = useState(null)
  const [corrections, setCorrections] = useState([])
  const [dialog, setDialog] = useState(null)
  const [firstIn, setFirstIn] = useState('')
  const [lastOut, setLastOut] = useState('')
  const [reason, setReason] = useState('')

  const query = useMemo(() => {
    const params = new URLSearchParams({ from, to })
    if (department) params.set('department_id', department)
    if (shift) params.set('shift_id', shift)
    if (employee) params.set('employee_id', employee)
    if (status) params.set('status', status)
    return params.toString()
  }, [from, to, department, shift, employee, status])

  const load = useCallback(async () => {
    try {
      const result = await apiFetch(`/factory/attendance/history?${query}`)
      setRows(result.data || []); setRulesConfigured(result.rules_configured !== false); setError('')
    } catch (e) { setError(e.message) }
  }, [query])
  const loadCorrections = useCallback(async () => {
    try { const result = await apiFetch('/factory/attendance/corrections'); setCorrections(result.data || []) } catch (e) { setError(e.message) }
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => { loadCorrections() }, [loadCorrections])

  const loadMonth = async () => {
    if (!monthEmployee) { setError('Choose an employee for the monthly history.'); return }
    try { const result = await apiFetch(`/factory/attendance/employee/${monthEmployee}/history?month=${month}`); setMonthData(result); setError('') } catch (e) { setError(e.message) }
  }
  const exportExcel = async () => {
    try {
      const response = await apiFetchRaw(`/factory/attendance/history.xlsx?${query}`)
      if (!response.ok) throw new Error('Export failed')
      const blob = await response.blob(); const url = URL.createObjectURL(blob)
      const link = document.createElement('a'); link.href = url; link.download = `factory-attendance-${from}-to-${to}.xlsx`; link.click(); URL.revokeObjectURL(url)
    } catch (e) { setError(e.message) }
  }
  const openCorrection = (row) => {
    if (!row.id) return
    setDialog(row); setFirstIn(localInput(row.first_in_at)); setLastOut(localInput(row.last_out_at)); setReason('')
  }
  const submitCorrection = async (event) => {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    try {
      await apiFetch('/factory/attendance/corrections', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attendance_id: dialog.id, first_in_at: istIso(firstIn), last_out_at: istIso(lastOut), reason }) })
      setDialog(null); setMessage('Correction sent for approval. The original punch remains visible.'); await loadCorrections()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const decideCorrection = async (correction, decision) => {
    setBusy(true); setError(''); setMessage('')
    try {
      await apiFetch(`/factory/attendance/corrections/${correction.id}/${decision}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision_reason: decision === 'reject' ? 'Rejected from attendance history' : 'Approved from attendance history' }) })
      setMessage(decision === 'approve' ? 'Correction approved and applied.' : 'Correction rejected.'); await loadCorrections(); await load()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }

  const monthDays = monthData?.days || []
  const leading = monthDays.length ? new Date(`${month}-01T00:00:00Z`).getUTCDay() : 0
  const pending = corrections.filter((row) => row.status === 'pending')
  return <section className="panel factory-panel">
    <header className="panel-header"><div><p className="eyebrow">SHIFT COMPLIANCE</p><h3>Attendance history</h3><p className="muted-copy">Date range, department, shift, employee and status filters. Times are shown in IST. Corrections need a reason and a different approver.</p></div><div className="stock-actions"><button className="secondary-btn" onClick={exportExcel}>Export Excel</button><button className="secondary-btn" onClick={load}>Refresh</button></div></header>
    {error && <div className="factory-warning" role="alert">{error}</div>}{message && <p className="factory-success" role="status">{message}</p>}
    {!rulesConfigured && <div className="notice info">Compliance rules not configured. Late and early minutes and worked hours are shown without a pass/fail verdict.</div>}
    <div className="factory-filters">
      <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <label>Department<select value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">All accessible departments</option>{departments.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
      <label>Shift<select value={shift} onChange={(e) => setShift(e.target.value)}><option value="">All shifts</option>{shifts.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
      <label>Employee<select value={employee} onChange={(e) => setEmployee(e.target.value)}><option value="">All employees</option>{employees.map((item) => <option value={item.id} key={item.id}>{item.full_name}</option>)}</select></label>
      <label>Status<select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{STATUS_OPTIONS.map((item) => <option value={item} key={item}>{label(item)}</option>)}</select></label>
    </div>
    <div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Employee</th><th>Date / shift</th><th>IN</th><th>OUT</th><th>Worked</th><th>Late</th><th>Early</th><th>Status</th><th>Machine time</th><th></th></tr></thead><tbody>
      {rows.map((row) => <tr key={`${row.employee_id}-${row.shift_id}-${row.shift_date}`}>
        <td><strong>{row.employee?.full_name || 'Employee'}</strong><small>{row.employee?.employee_code}</small></td>
        <td>{row.shift_date}<small>{row.shift?.name || '—'}</small></td>
        <td>{fmtClock(row.first_in_at)}</td><td>{fmtClock(row.last_out_at)}</td>
        <td>{hours(row.worked_minutes)}</td>
        <td>{row.compliance?.late_minutes ?? '—'}{row.compliance?.late_minutes != null ? ' min' : ''}</td>
        <td>{row.compliance?.early_minutes ?? '—'}{row.compliance?.early_minutes != null ? ' min' : ''}</td>
        <td><StatusBadge status={row.status} configured={row.compliance?.configured} /></td>
        <td>{hours(row.machine_minutes)}</td>
        <td>{row.id && <button className="secondary-btn" onClick={() => openCorrection(row)}>Correct</button>}</td>
      </tr>)}
    </tbody></table>{!rows.length && <p className="factory-empty">No attendance records for these filters.</p>}</div>

    <section className="factory-attendance-month">
      <div className="panel-header"><div><p className="eyebrow">EMPLOYEE HISTORY</p><h3>Month view</h3><p className="muted-copy">Pick an employee and a month for a day calendar, table and monthly summary.</p></div></div>
      <div className="factory-filters"><label>Employee<select value={monthEmployee} onChange={(e) => setMonthEmployee(e.target.value)}><option value="">Choose employee</option>{employees.map((item) => <option value={item.id} key={item.id}>{item.full_name} · {item.employee_code}</option>)}</select></label><label>Month<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label><button className="secondary-btn" onClick={loadMonth}>Load month</button></div>
      {monthData && <>
        <div className="factory-stats"><article className="factory-stat"><span>Present</span><strong>{monthData.summary.present_days}</strong></article><article className="factory-stat"><span>Absent</span><strong>{monthData.summary.absent_days}</strong></article><article className="factory-stat"><span>Late arrivals</span><strong>{monthData.summary.late_arrivals}</strong></article><article className="factory-stat"><span>Early exits</span><strong>{monthData.summary.early_exits}</strong></article><article className="factory-stat"><span>Missed punches</span><strong>{monthData.summary.missed_punches}</strong></article><article className="factory-stat"><span>Total hours</span><strong>{hours(monthData.summary.total_worked_minutes)}</strong></article><article className="factory-stat"><span>Extra hours</span><strong>{hours(monthData.summary.extra_minutes)}</strong></article></div>
        {monthData.rules_configured === false && <div className="notice info">Compliance rules not configured. Statuses show raw times only.</div>}
        <div className="factory-month-calendar"><div className="factory-calendar-weekday">Sun</div><div className="factory-calendar-weekday">Mon</div><div className="factory-calendar-weekday">Tue</div><div className="factory-calendar-weekday">Wed</div><div className="factory-calendar-weekday">Thu</div><div className="factory-calendar-weekday">Fri</div><div className="factory-calendar-weekday">Sat</div>
          {Array.from({ length: leading }).map((_, index) => <div key={`blank-${index}`} className="factory-calendar-day is-blank" />)}
          {monthDays.map((day) => <div key={day.shift_date} className={`factory-calendar-day status-${day.status || 'recorded'}`} title={`${day.shift_date} · ${label(day.status)}`}><strong>{Number(day.shift_date.slice(-2))}</strong><small>{day.first_in_at ? fmtClock(day.first_in_at) : '—'}{day.last_out_at ? ` – ${fmtClock(day.last_out_at)}` : ''}</small><span>{hours(day.worked_minutes)}</span></div>)}
        </div>
        <details className="factory-details" open><summary>Daily table</summary><div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Date</th><th>Shift</th><th>IN</th><th>OUT</th><th>Hours</th><th>Status</th></tr></thead><tbody>{monthDays.map((day) => <tr key={day.shift_date}><td>{day.shift_date}</td><td>{day.shift?.name || '—'}</td><td>{fmtClock(day.first_in_at)}</td><td>{fmtClock(day.last_out_at)}</td><td>{hours(day.worked_minutes)}</td><td><StatusBadge status={day.status} configured={day.compliance?.configured} /></td></tr>)}</tbody></table></div></details>
      </>}
    </section>

    <section className="factory-attendance-corrections"><div className="panel-header"><div><p className="eyebrow">AUDIT-SAFE CHANGES</p><h3>Correction requests</h3><p className="muted-copy">Original punches stay in history. Approval must come from someone other than the requester.</p></div><span className="factory-status status-not_specified">{pending.length} pending</span></div>
      <div className="factory-table-wrap"><table className="factory-table"><thead><tr><th>Employee</th><th>Shift date</th><th>Requested</th><th>Reason</th><th>Status</th><th></th></tr></thead><tbody>
        {corrections.slice(0, 30).map((row) => <tr key={row.id}><td>{row.employee?.full_name || 'Employee'}</td><td>{row.shift_date}</td><td>{fmtClock(row.corrected_values?.first_in_at)} → {fmtClock(row.corrected_values?.last_out_at)}</td><td>{row.reason}</td><td>{label(row.status)}</td><td>{row.status === 'pending' && <><button className="secondary-btn" disabled={busy} onClick={() => decideCorrection(row, 'approve')}>Approve</button><button className="secondary-btn" disabled={busy} onClick={() => decideCorrection(row, 'reject')}>Reject</button></>}</td></tr>)}
      </tbody></table>{!corrections.length && <p className="factory-empty">No correction requests.</p>}</div>
    </section>

    {dialog && <div className="factory-modal-backdrop" role="presentation"><form className="panel factory-transfer-dialog" onSubmit={submitCorrection}><h4>Correct attendance · {dialog.employee?.full_name}</h4><p className="muted-copy">Original: {fmtTime(dialog.first_in_at)} → {fmtTime(dialog.last_out_at)}</p><label>Corrected IN (IST)<input type="datetime-local" value={firstIn} onChange={(e) => setFirstIn(e.target.value)} /></label><label>Corrected OUT (IST)<input type="datetime-local" value={lastOut} onChange={(e) => setLastOut(e.target.value)} /></label><label>Reason<input required minLength="3" value={reason} onChange={(e) => setReason(e.target.value)} /></label><div className="factory-action-row"><button className="primary-btn" disabled={busy}>Send for approval</button><button type="button" className="secondary-btn" onClick={() => setDialog(null)}>Cancel</button></div></form></div>}
  </section>
}
