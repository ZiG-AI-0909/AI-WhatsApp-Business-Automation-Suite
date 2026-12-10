'use strict'

// Shift compliance for the two fixed 12-hour factory shifts. All comparisons
// happen on real instants; shift dates are business dates in IST.
const IST = 'Asia/Kolkata'

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function shiftWindow(shiftDate, shift) {
  if (!shiftDate || !shift?.start_time || !shift?.end_time) return null
  const start = new Date(`${shiftDate}T${String(shift.start_time).slice(0, 8)}+05:30`)
  const end = new Date(`${shiftDate}T${String(shift.end_time).slice(0, 8)}+05:30`)
  if (shift.crosses_midnight) end.setUTCDate(end.getUTCDate() + 1)
  return { start, end }
}

function minutesBetween(from, to) {
  return Math.max(0, Math.round((new Date(to) - new Date(from)) / 60000))
}

function complianceRules(shift) {
  const requiredMinutes = numberOrNull(shift?.regular_minutes)
  const lateTolerance = numberOrNull(shift?.grace_minutes)
  const earlyTolerance = numberOrNull(shift?.early_out_tolerance_minutes)
  return {
    required_minutes: requiredMinutes,
    late_in_tolerance_minutes: lateTolerance,
    early_out_tolerance_minutes: earlyTolerance,
    break_minutes: numberOrNull(shift?.break_minutes) || 0,
    configured: requiredMinutes != null && lateTolerance != null && earlyTolerance != null,
  }
}

const FLAG_LABELS = {
  late_arrival: 'Late arrival',
  left_early: 'Left early',
  short_hours: 'Short hours',
  extra_hours: 'Extra hours',
  missed_out: 'Missed punch',
  absent: 'Absent',
  full_shift: 'Full shift',
}

function complianceFor({ firstIn = null, lastOut = null, shift, shiftDate, now = new Date(), cutoffMinutes = 60 }) {
  const rules = complianceRules(shift)
  const window = shiftWindow(shiftDate, shift)
  const base = {
    ...rules,
    shift_start_at: window?.start.toISOString() || null,
    shift_end_at: window?.end.toISOString() || null,
    first_in_at: firstIn,
    last_out_at: lastOut,
    late_minutes: null,
    early_minutes: null,
    stayed_late_minutes: null,
    worked_minutes: null,
    extra_minutes: null,
    flags: [],
    status: null,
    verdict: null,
  }
  if (!window) return { ...base, status: 'absent', flags: ['absent'] }
  if (!firstIn) return { ...base, status: 'absent', flags: ['absent'] }

  const lateMinutes = minutesBetween(window.start, firstIn)
  const result = { ...base, late_minutes: lateMinutes }
  if (!lastOut) {
    const deadline = new Date(window.end.getTime() + Number(cutoffMinutes || 0) * 60000)
    const missed = new Date(now) >= deadline
    return {
      ...result,
      flags: [...(rules.configured && lateMinutes > rules.late_in_tolerance_minutes ? ['late_arrival'] : []), ...(missed ? ['missed_out'] : [])],
      status: missed ? 'missed_punch' : 'working',
      verdict: missed ? 'Missed punch' : null,
    }
  }

  const spanMinutes = minutesBetween(firstIn, lastOut)
  const workedMinutes = Math.max(0, spanMinutes - rules.break_minutes)
  const earlyMinutes = Math.max(0, Math.round((window.end - new Date(lastOut)) / 60000))
  const stayedLateMinutes = Math.max(0, Math.round((new Date(lastOut) - window.end) / 60000))
  result.last_out_at = lastOut
  result.worked_minutes = workedMinutes
  result.early_minutes = earlyMinutes
  result.stayed_late_minutes = stayedLateMinutes

  if (!rules.configured) return result

  const flags = []
  if (lateMinutes > rules.late_in_tolerance_minutes) flags.push('late_arrival')
  if (earlyMinutes > rules.early_out_tolerance_minutes) flags.push('left_early')
  if (workedMinutes < rules.required_minutes) flags.push('short_hours')
  if (workedMinutes > rules.required_minutes) {
    flags.push('extra_hours')
    result.extra_minutes = workedMinutes - rules.required_minutes
  }
  if (!flags.length) flags.push('full_shift')
  const status = flags.includes('late_arrival') ? 'late_arrival'
    : flags.includes('left_early') ? 'left_early'
      : flags.includes('short_hours') ? 'short_hours'
        : flags.includes('extra_hours') ? 'extra_hours' : 'full_shift'
  return { ...result, flags, status, verdict: FLAG_LABELS[status] }
}

// Every employee on the roster for that business date, whether or not a punch
// exists. Stored `first_in_at`/`last_out_at` remain the source of truth.
function buildDateHistory({ employees = [], attendance = [], date, now = new Date(), cutoffMinutes = 60 }) {
  return employees.map((employee) => {
    const row = attendance.find((entry) => entry.employee_id === employee.id)
    if (!row) {
      return {
        employee, employee_id: employee.id, shift_date: date, first_in_at: null, last_out_at: null,
        status: 'absent', flags: ['absent'], worked_minutes: null, late_minutes: null, early_minutes: null,
        configured: false, compliance: null,
      }
    }
    const compliance = complianceFor({ firstIn: row.first_in_at, lastOut: row.last_out_at, shift: row.shift, shiftDate: row.shift_date || date, now, cutoffMinutes })
    return {
      ...row,
      employee,
      employee_id: employee.id,
      compliance,
      status: compliance.status,
      flags: compliance.flags,
      worked_minutes: compliance.worked_minutes,
      late_minutes: compliance.late_minutes,
      early_minutes: compliance.early_minutes,
      configured: compliance.configured,
    }
  })
}

function summarizeMonth(rows = []) {
  const summary = {
    days: rows.length,
    present_days: 0,
    absent_days: 0,
    late_arrivals: 0,
    early_exits: 0,
    missed_punches: 0,
    full_shifts: 0,
    total_worked_minutes: 0,
    extra_minutes: 0,
    rules_configured: true,
  }
  for (const row of rows) {
    const compliance = row.compliance || row
    if (compliance.configured === false) summary.rules_configured = false
    if (row.first_in_at || compliance.first_in_at) summary.present_days += 1
    else { summary.absent_days += 1; continue }
    if ((compliance.flags || row.flags || []).includes('late_arrival')) summary.late_arrivals += 1
    if ((compliance.flags || row.flags || []).includes('left_early')) summary.early_exits += 1
    if ((compliance.flags || row.flags || []).includes('missed_out') || row.status === 'missed_punch') summary.missed_punches += 1
    if ((compliance.flags || row.flags || []).includes('full_shift')) summary.full_shifts += 1
    summary.total_worked_minutes += Number(compliance.worked_minutes || 0)
    summary.extra_minutes += Number(compliance.extra_minutes || 0)
  }
  return summary
}

module.exports = { IST, complianceRules, complianceFor, shiftWindow, buildDateHistory, summarizeMonth, FLAG_LABELS }
