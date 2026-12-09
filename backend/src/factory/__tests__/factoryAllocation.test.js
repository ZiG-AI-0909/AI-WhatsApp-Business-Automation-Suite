'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { validateAllocationInput, machineOperatorConflict, presentAt, allocationReport } = require('../factoryAllocation')
const { clipInterval } = require('../factoryTime')

const migration = fs.readFileSync(path.resolve(__dirname, '../../../../supabase-002-factory-attendance-allocation-migration.sql'), 'utf8')

test('allocation requires one machine or work area and valid role', () => {
  assert.deepEqual(validateAllocationInput({ employee_id: 'e', department_id: 'd', shift_id: 's', shift_date: '2026-12-09', assigned_role: 'helper', machine_id: 'm', start_at: '2026-12-09T06:00:00Z' }), [])
  assert.match(validateAllocationInput({ assigned_role: 'staff' }).join(' '), /operator or helper/)
})

test('single-operator rule applies to physical machines, never to shared work areas', () => {
  const existingMachineOperator = { machine_id: 'machine-1', work_area_id: null, assigned_role: 'operator', start_at: '2026-12-09T06:00:00Z', end_at: null }
  assert.equal(machineOperatorConflict({ machine_id: 'machine-1', assigned_role: 'operator', start_at: '2026-12-09T07:00:00Z' }, [existingMachineOperator]), true)
  assert.equal(machineOperatorConflict({ work_area_id: 'area-1', assigned_role: 'operator', start_at: '2026-12-09T07:00:00Z' }, [{ ...existingMachineOperator, machine_id: null, work_area_id: 'area-1' }]), false)
  assert.equal(machineOperatorConflict({ machine_id: 'machine-1', assigned_role: 'helper', start_at: '2026-12-09T07:00:00Z' }, [existingMachineOperator]), false)
})

test('machine time is clipped to attendance in/out and helper operator is derived by overlap', () => {
  const clipped = clipInterval('2026-12-09T05:00:00Z', '2026-12-09T08:00:00Z', '2026-12-09T06:00:00Z', '2026-12-09T07:00:00Z')
  assert.equal(clipped.minutes, 60)
  const operator = { id: 'o', employee_id: 'op', employee_name: 'Operator One', assigned_role: 'operator', machine_id: 'm', shift_id: 's', shift_date: '2026-12-09', start_at: '2026-12-09T06:00:00Z', end_at: '2026-12-09T07:00:00Z' }
  const helper = { id: 'h', employee_id: 'hp', assigned_role: 'helper', machine_id: 'm', shift_id: 's', shift_date: '2026-12-09', start_at: '2026-12-09T06:15:00Z', end_at: '2026-12-09T06:45:00Z' }
  const rows = allocationReport({ allocations: [operator, helper], attendance: [{ employee_id: 'hp', shift_id: 's', shift_date: '2026-12-09', first_in_at: '2026-12-09T06:00:00Z', last_out_at: '2026-12-09T07:00:00Z', worked_minutes: 60 }] })
  assert.equal(rows.find((row) => row.id === 'h').minutes, 30)
  assert.deepEqual(rows.find((row) => row.id === 'h').operators_helped, ['Operator One'])
})

test('attendance presence requires IN and no OUT at the allocation time', () => {
  assert.equal(presentAt({ first_in_at: '2026-12-09T06:00:00Z', last_out_at: null }, '2026-12-09T07:00:00Z'), true)
  assert.equal(presentAt({ first_in_at: '2026-12-09T06:00:00Z', last_out_at: '2026-12-09T07:00:00Z' }, '2026-12-09T07:01:00Z'), false)
})

test('migration enforces overlap at database level and transfers close then create in one function transaction', () => {
  assert.match(migration, /factory_allocations_employee_no_overlap[\s\S]*?exclude using gist/i)
  assert.match(migration, /drop constraint if exists factory_allocations_machine_one_operator[\s\S]*?exclude using gist \(machine_id with =,[\s\S]*?assigned_role='operator' and machine_id is not null/i)
  assert.match(migration, /exclude using gist \(employee_id with =,[\s\S]*?where \(voided_at is null\)/i)
  assert.match(migration, /create or replace function public\.factory_transfer[\s\S]*?for update[\s\S]*?update public\.factory_machine_allocations set end_at=at_time[\s\S]*?insert into public\.factory_machine_allocations/i)
  assert.match(migration, /idempotency_key text unique/i)
})
