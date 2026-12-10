'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { complianceFor, complianceRules, buildDateHistory, summarizeMonth, shiftWindow } = require('../factoryCompliance')
const { idempotencyKey } = require('../factoryAttendance')

const FIRST = { start_time: '06:00:00', end_time: '18:00:00', crosses_midnight: false, regular_minutes: 720, grace_minutes: 10, early_out_tolerance_minutes: 10, break_minutes: 0 }
const SECOND = { start_time: '18:00:00', end_time: '06:00:00', crosses_midnight: true, regular_minutes: 720, grace_minutes: 10, early_out_tolerance_minutes: 10, break_minutes: 0 }

test('night shift 17:55 IN and 06:05 OUT next day is a complete extra-hours shift', () => {
  const result = complianceFor({ firstIn: '2026-12-09T17:55:00+05:30', lastOut: '2026-12-10T06:05:00+05:30', shift: SECOND, shiftDate: '2026-12-09' })
  assert.equal(result.worked_minutes, 730)
  assert.equal(result.late_minutes, 0)
  assert.equal(result.early_minutes, 0)
  assert.equal(result.stayed_late_minutes, 5)
  assert.ok(result.flags.includes('extra_hours'))
  assert.equal(result.status, 'extra_hours')
})

test('late arrival is measured beyond the configured late-in tolerance', () => {
  const result = complianceFor({ firstIn: '2026-12-09T06:20:00+05:30', lastOut: '2026-12-09T18:10:00+05:30', shift: FIRST, shiftDate: '2026-12-09' })
  assert.equal(result.late_minutes, 20)
  assert.ok(result.flags.includes('late_arrival'))
  assert.equal(result.status, 'late_arrival')
})

test('early exit is measured beyond the configured early-out tolerance', () => {
  const result = complianceFor({ firstIn: '2026-12-09T05:58:00+05:30', lastOut: '2026-12-09T17:30:00+05:30', shift: FIRST, shiftDate: '2026-12-09' })
  assert.equal(result.early_minutes, 30)
  assert.ok(result.flags.includes('left_early'))
  assert.equal(result.status, 'left_early')
})

test('missing OUT is flagged only after the shift-end cut-off', () => {
  const before = complianceFor({ firstIn: '2026-12-09T06:00:00+05:30', lastOut: null, shift: FIRST, shiftDate: '2026-12-09', now: '2026-12-09T18:30:00+05:30', cutoffMinutes: 60 })
  assert.equal(before.status, 'working')
  const after = complianceFor({ firstIn: '2026-12-09T06:00:00+05:30', lastOut: null, shift: FIRST, shiftDate: '2026-12-09', now: '2026-12-09T19:30:00+05:30', cutoffMinutes: 60 })
  assert.equal(after.status, 'missed_punch')
  assert.equal(after.verdict, 'Missed punch')
})

test('unset compliance rules show raw late minutes without a verdict', () => {
  const shift = { start_time: '06:00:00', end_time: '18:00:00', crosses_midnight: false, regular_minutes: null, grace_minutes: null, early_out_tolerance_minutes: null, break_minutes: null }
  const rules = complianceRules(shift)
  assert.equal(rules.configured, false)
  const result = complianceFor({ firstIn: '2026-12-09T06:25:00+05:30', lastOut: '2026-12-09T17:40:00+05:30', shift, shiftDate: '2026-12-09' })
  assert.equal(result.status, null)
  assert.equal(result.verdict, null)
  assert.equal(result.late_minutes, 25)
  assert.equal(result.early_minutes, 20)
  assert.equal(result.worked_minutes, 675)
})

test('duplicate punches produce the same idempotency key', () => {
  const punch = { source: 'hr', source_event_id: 'evt-1', employee_id: 'e1', normalized_punched_at: '2026-12-09T00:30:00.000Z', direction: 'in' }
  assert.equal(idempotencyKey(punch), idempotencyKey({ ...punch }))
  assert.notEqual(idempotencyKey(punch), idempotencyKey({ ...punch, direction: 'out' }))
})

test('date history for a past date uses stored punches and includes absent employees', () => {
  const employees = [{ id: 'e1', full_name: 'Present' }, { id: 'e2', full_name: 'Absent' }]
  const attendance = [{ employee_id: 'e1', shift_date: '2026-11-02', first_in_at: '2026-11-02T00:32:00.000Z', last_out_at: '2026-11-02T12:31:00.000Z', shift: FIRST }]
  const rows = buildDateHistory({ employees, attendance, date: '2026-11-02' })
  assert.equal(rows.find((row) => row.employee_id === 'e1').first_in_at, '2026-11-02T00:32:00.000Z')
  assert.equal(rows.find((row) => row.employee_id === 'e1').worked_minutes, 719)
  assert.equal(rows.find((row) => row.employee_id === 'e2').status, 'absent')
})

test('monthly summary counts present, absent, late, early and missed punch days', () => {
  const rows = [
    { first_in_at: '2026-12-01T00:30:00Z', compliance: { flags: ['full_shift'], worked_minutes: 720, configured: true, first_in_at: '2026-12-01T00:30:00Z' } },
    { first_in_at: '2026-12-02T00:50:00Z', compliance: { flags: ['late_arrival'], worked_minutes: 700, configured: true, first_in_at: '2026-12-02T00:50:00Z' } },
    { first_in_at: '2026-12-03T00:30:00Z', compliance: { flags: ['missed_out'], worked_minutes: null, configured: true, first_in_at: '2026-12-03T00:30:00Z' } },
    { first_in_at: null, compliance: { flags: ['absent'], configured: false } },
  ]
  const summary = summarizeMonth(rows)
  assert.equal(summary.present_days, 3)
  assert.equal(summary.absent_days, 1)
  assert.equal(summary.late_arrivals, 1)
  assert.equal(summary.missed_punches, 1)
  assert.equal(summary.total_worked_minutes, 1420)
  assert.equal(summary.rules_configured, false)
})

test('night shift window crosses midnight in IST', () => {
  const window = shiftWindow('2026-12-09', SECOND)
  assert.equal(window.start.toISOString(), '2026-12-09T12:30:00.000Z')
  assert.equal(window.end.toISOString(), '2026-12-10T00:30:00.000Z')
})
