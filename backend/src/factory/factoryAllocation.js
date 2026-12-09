'use strict'

const { clipInterval, buildMachineTimeRows } = require('./factoryTime')

function validateAllocationInput(input) {
  const errors = []
  if (!input.employee_id) errors.push('Choose an employee')
  if (!input.department_id) errors.push('Choose a department')
  if (!input.shift_id || !input.shift_date) errors.push('Choose a shift and shift date')
  if (!['operator', 'helper'].includes(input.assigned_role)) errors.push('Role must be operator or helper')
  if (!input.machine_id && !input.work_area_id) errors.push('Choose a machine or work area')
  if (input.machine_id && input.work_area_id) errors.push('Choose one machine or work area')
  if (!input.start_at || !Number.isFinite(new Date(input.start_at).getTime())) errors.push('Choose a valid allocation start time')
  if (input.end_at && (!Number.isFinite(new Date(input.end_at).getTime()) || new Date(input.end_at) <= new Date(input.start_at))) errors.push('End time must be after start time')
  return errors
}

function machineOperatorConflict(input, existingAllocations = []) {
  // Team work areas deliberately allow multiple operators; only physical machines are single-operator targets.
  if (input.assigned_role !== 'operator' || !input.machine_id) return false
  const start = new Date(input.start_at).getTime()
  const end = input.end_at ? new Date(input.end_at).getTime() : Number.POSITIVE_INFINITY
  return existingAllocations.some((row) => {
    if (row.machine_id !== input.machine_id || row.assigned_role !== 'operator' || row.voided_at) return false
    const existingStart = new Date(row.start_at).getTime()
    const existingEnd = row.end_at ? new Date(row.end_at).getTime() : Number.POSITIVE_INFINITY
    return start < existingEnd && existingStart < end
  })
}

function presentAt(attendance, at) {
  return Boolean(attendance?.first_in_at && new Date(attendance.first_in_at) <= new Date(at) && (!attendance.last_out_at || new Date(attendance.last_out_at) > new Date(at)))
}

function allocationReport(data) {
  const attendanceByEmployee = Object.fromEntries(data.attendance.map((row) => [`${row.employee_id}:${row.shift_id}:${row.shift_date}`, row]))
  const rows = buildMachineTimeRows({ allocations: data.allocations, attendanceByEmployee, operators: data.allocations.filter((row) => row.assigned_role === 'operator') })
  const totals = new Map()
  const keyFor = (row) => `${row.employee_id}:${row.shift_id}:${row.shift_date}`
  for (const row of rows) totals.set(keyFor(row), (totals.get(keyFor(row)) || 0) + row.minutes)
  const enriched = rows.map((row) => {
    const attendance = attendanceByEmployee[keyFor(row)]
    const total = totals.get(keyFor(row)) || 0
    return { ...row, total_machine_minutes: total, total_present_minutes: attendance?.worked_minutes ?? null, attendance_status: attendance?.attendance_status || null, unassigned_minutes: attendance?.worked_minutes == null ? null : Math.max(0, attendance.worked_minutes - total) }
  })
  const allocationKeys = new Set(rows.map(keyFor))
  for (const attendance of data.attendance) {
    const key = keyFor(attendance)
    if (allocationKeys.has(key)) continue
    const total = 0
    enriched.push({ id: `attendance:${key}`, employee_id: attendance.employee_id, department_id: attendance.department_id, shift_id: attendance.shift_id, shift_date: attendance.shift_date, assigned_role: data.employees?.find?.((employee) => employee.id === attendance.employee_id)?.primary_role || '', start_at: attendance.first_in_at, end_at: attendance.last_out_at, minutes: 0, total_machine_minutes: total, total_present_minutes: attendance.worked_minutes, attendance_status: attendance.attendance_status, unassigned_minutes: attendance.worked_minutes, no_attendance: false, machine: null, operators_helped: [] })
  }
  return enriched
}

module.exports = { validateAllocationInput, machineOperatorConflict, presentAt, allocationReport, clipInterval }
