'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { currentShift, liveLabel } = require('../factoryTime')
const { scopeDepartments } = require('../../routes/factoryRouteUtils')

test('IN without OUT is live during the active shift and leaves after OUT', () => {
  const end = '2026-12-09T12:30:00.000Z'
  assert.equal(liveLabel({ firstIn: '2026-12-09T00:30:00Z', lastOut: null, shiftEnd: end, now: '2026-12-09T06:30:00Z' }), 'working')
  assert.equal(liveLabel({ firstIn: '2026-12-09T00:30:00Z', lastOut: '2026-12-09T06:00:00Z', shiftEnd: end, now: '2026-12-09T06:30:00Z' }), 'checked_out')
})

test('night shift employee remains attached to its start date after midnight', () => {
  assert.deepEqual(currentShift(new Date('2026-12-10T00:30:00+05:30')), { shiftCode: 'SECOND', shiftDate: '2026-12-09' })
})

test('ended shift with no OUT is labelled missed punch after the configured cutoff', () => {
  assert.equal(liveLabel({ firstIn: '2026-12-09T00:30:00Z', lastOut: null, shiftEnd: '2026-12-09T12:30:00Z', now: '2026-12-09T12:45:00Z', cutoffMinutes: 60 }), 'awaiting_punch')
  assert.equal(liveLabel({ firstIn: '2026-12-09T00:30:00Z', lastOut: null, shiftEnd: '2026-12-09T12:30:00Z', now: '2026-12-09T13:31:00Z', cutoffMinutes: 60 }), 'missed_punch')
})

test('supervisor department scope only permits explicitly granted departments', () => {
  assert.deepEqual(scopeDepartments({ factory: { isAdmin: false, departmentIds: ['dept-a', 'dept-b'] } }, 'dept-b'), ['dept-b'])
  assert.deepEqual(scopeDepartments({ factory: { isAdmin: false, departmentIds: ['dept-a', 'dept-b'] } }, 'dept-c'), [])
})

test('live endpoint enforces department scope and uses no realtime service', () => {
  const route = fs.readFileSync(path.resolve(__dirname, '../../routes/factoryAttendance.js'), 'utf8')
  const view = fs.readFileSync(path.resolve(__dirname, '../../../../frontend/src/factory/FactoryAttendanceViews.jsx'), 'utf8')
  assert.match(route, /router\.get\('\/live', requireFactoryAccess\(\)/)
  assert.match(route, /scopeDepartments\(req, req\.query\.department_id\)/)
  assert.match(view, /setInterval\(load, 30000\)/)
})
