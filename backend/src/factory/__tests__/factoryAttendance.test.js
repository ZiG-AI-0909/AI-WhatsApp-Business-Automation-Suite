'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { parsePunchInstant, validatePunches } = require('../factoryAttendance')
const { summarizePunches, dateShiftForPunch } = require('../factoryTime')

test('night shift punches after midnight keep the date the shift started', () => {
  assert.deepEqual(dateShiftForPunch('2026-12-10T00:30:00+05:30'), { shiftDate: '2026-12-09', shiftCode: 'SECOND' })
})

test('attendance counts from first IN through last OUT across midnight', () => {
  const result = summarizePunches([
    { direction: 'out', punched_at: '2026-12-10T06:02:00+05:30' },
    { direction: 'in', punched_at: '2026-12-09T18:01:00+05:30' },
  ])
  assert.equal(result.attendance_status, 'complete')
  assert.equal(result.worked_minutes, 721)
})

test('missing OUT is explicitly flagged without estimating worked time', () => {
  const result = summarizePunches([{ direction: 'in', punched_at: '2026-12-09T06:02:00+05:30' }])
  assert.equal(result.attendance_status, 'missed_punch')
  assert.equal(result.last_out_at, null)
  assert.equal(result.worked_minutes, null)
})

test('CSV local date-times are interpreted in IST and rows are validated', () => {
  assert.equal(parsePunchInstant('2026-12-09 06:02').toISOString(), '2026-12-09T00:32:00.000Z')
  const rows = validatePunches([{ employee_code: 'SEPL-E0001', punched_at: '2026-12-09 06:02', direction: 'in' }], new Map([['SEPL-E0001', { id: 'e1', full_name: 'Operator' }]]))
  assert.equal(rows[0].errors.length, 0)
  assert.equal(rows[0].normalized_punched_at, '2026-12-09T00:32:00.000Z')
})
