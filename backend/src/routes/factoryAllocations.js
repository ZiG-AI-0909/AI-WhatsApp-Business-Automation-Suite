'use strict'

const express = require('express')
const crypto = require('crypto')
const ExcelJS = require('exceljs')
const { supabase } = require('../database/supabaseClient')
const { requireFactoryAccess } = require('../factory/factoryAccess')
const { checkDb } = require('../factory/factoryService')
const { scopeDepartments } = require('./factoryRouteUtils')
const { validateAllocationInput, machineOperatorConflict } = require('../factory/factoryAllocation')

const router = express.Router()
const view = requireFactoryAccess()
const supervisor = requireFactoryAccess({ roles: ['admin', 'supervisor'] })
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fail(res, error) {
  console.error('[factory allocations]', error.message)
  if (error.code === '23P01') return res.status(409).json({ error: 'That allocation overlaps an existing operator or employee assignment.', code: 'FACTORY_ALLOCATION_OVERLAP' })
  return res.status(error.status || 500).json({ error: error.status ? error.message : 'Factory allocation request failed.', code: error.code || 'FACTORY_ALLOCATION_FAILED' })
}

router.get('/board', view, async (req, res) => {
  try {
    const shiftDate = String(req.query.shift_date || '')
    const shiftId = String(req.query.shift_id || '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(shiftDate) || !uuid.test(shiftId)) return res.status(400).json({ error: 'Choose a valid shift date and shift.' })
    const departments = scopeDepartments(req, req.query.department_id)
    const [machineQuery, employeeQuery, attendanceQuery, allocationQuery] = [
      (() => { let q = supabase.from('factory_machines').select('id,department_id,machine_no,name,kind,operational_status,active').eq('active', true); if (departments) q = q.in('department_id', departments); return q.order('machine_no') })(),
      (() => { let q = supabase.from('factory_employees').select('id,employee_code,full_name,department_id,primary_role').eq('active', true); if (departments) q = q.in('department_id', departments); return q.order('full_name') })(),
      (() => { let q = supabase.from('factory_attendance').select('*').eq('shift_date', shiftDate).eq('shift_id', shiftId); if (departments) q = q.in('department_id', departments); return q })(),
      (() => { let q = supabase.from('factory_machine_allocations').select('*').eq('shift_date', shiftDate).eq('shift_id', shiftId).is('voided_at', null); if (departments) q = q.in('department_id', departments); return q.order('start_at') })(),
    ]
    const results = await Promise.all([machineQuery, employeeQuery, attendanceQuery, allocationQuery])
    results.forEach((result) => { if (result.error) throw result.error })
    const [machines, employees, attendance, allocations] = results.map((result) => result.data || [])
    const attendanceByEmployee = new Map(attendance.map((row) => [row.employee_id, row]))
    const employeeById = new Map(employees.map((row) => [row.id, row]))
    const machineCards = machines.map((machine) => {
      const rows = allocations.filter((row) => (row.machine_id || row.work_area_id) === machine.id)
      const activeNow = (row) => !row.end_at && new Date(row.start_at) <= new Date()
      return { ...machine, operator: rows.find((row) => row.assigned_role === 'operator' && activeNow(row)), helpers: rows.filter((row) => row.assigned_role === 'helper' && activeNow(row)), allocations: rows.map((row) => ({ ...row, employee: employeeById.get(row.employee_id) })) }
    })
    const presentUnassigned = employees.filter((employee) => {
      const attendanceRow = attendanceByEmployee.get(employee.id)
      const onShiftNow = Boolean(attendanceRow?.first_in_at && !attendanceRow.last_out_at)
      const hasAllocation = allocations.some((row) => row.employee_id === employee.id && !row.end_at && new Date(row.start_at) <= new Date())
      return onShiftNow && !hasAllocation && ['operator', 'helper'].includes(employee.primary_role)
    }).map((employee) => ({ ...employee, checked_in_at: attendanceByEmployee.get(employee.id)?.first_in_at }))
    return res.json({ data: { machines: machineCards, employees, attendance, allocations, present_unassigned, departments: departments || [] } })
  } catch (error) { return fail(res, error) }
})

router.post('/', supervisor, async (req, res) => {
  try {
    const body = req.body || {}
    const input = { ...body, idempotency_key: body.idempotency_key || crypto.randomUUID() }
    const prior = checkDb(await supabase.from('factory_machine_allocations').select('*').eq('supervisor_id', req.factory.userId).eq('idempotency_key', input.idempotency_key).maybeSingle(), 'Could not check allocation retry')
    if (prior) return res.json({ allocation: prior, already_allocated: true })
    const errors = validateAllocationInput(input)
    if (errors.length) return res.status(400).json({ error: errors.join('. ') })
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(input.department_id)) return res.status(403).json({ error: 'You cannot allocate employees in this department.' })
    if (input.assigned_role === 'operator' && input.machine_id) {
      const existing = checkDb(await supabase.from('factory_machine_allocations').select('machine_id,assigned_role,start_at,end_at,voided_at').eq('machine_id', input.machine_id).eq('assigned_role', 'operator').is('voided_at', null), 'Could not check current machine operator') || []
      if (machineOperatorConflict(input, existing)) return res.status(409).json({ error: 'This machine already has an operator allocated during that time. Work areas may have multiple operators.', code: 'FACTORY_MACHINE_OPERATOR_CONFLICT' })
    }
    const result = checkDb(await supabase.rpc('factory_allocate', { p_actor_id: req.factory.userId, p_data: input }), 'Could not allocate employee')
    return res.status(201).json({ allocation: result })
  } catch (error) { return fail(res, error) }
})

router.post('/transfer', supervisor, async (req, res) => {
  try {
    const body = req.body || {}
    if (!body.employee_id || !body.department_id || !body.transfer_at || !body.idempotency_key || (!body.machine_id && !body.work_area_id)) return res.status(400).json({ error: 'Employee, department, destination, transfer time and idempotency key are required.' })
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(body.department_id)) return res.status(403).json({ error: 'You cannot transfer employees outside your departments.' })
    const active = checkDb(await supabase.from('factory_machine_allocations').select('assigned_role,department_id').eq('employee_id', body.employee_id).eq('department_id', body.department_id).is('end_at', null).is('voided_at', null).maybeSingle(), 'Could not check active allocation')
    if (active?.assigned_role === 'operator' && body.machine_id) {
      const existing = checkDb(await supabase.from('factory_machine_allocations').select('employee_id,machine_id,assigned_role,start_at,end_at,voided_at').eq('machine_id', body.machine_id).eq('assigned_role', 'operator').is('voided_at', null).neq('employee_id', body.employee_id), 'Could not check destination operator') || []
      if (machineOperatorConflict({ machine_id: body.machine_id, assigned_role: 'operator', start_at: body.transfer_at }, existing)) return res.status(409).json({ error: 'The destination machine already has an operator during that time.', code: 'FACTORY_MACHINE_OPERATOR_CONFLICT' })
    }
    const result = checkDb(await supabase.rpc('factory_transfer', { p_actor_id: req.factory.userId, p_data: body }), 'Could not transfer employee')
    return res.json({ allocation: result })
  } catch (error) { return fail(res, error) }
})

router.post('/:id/end', supervisor, async (req, res) => {
  try {
    const allocation = checkDb(await supabase.from('factory_machine_allocations').select('*').eq('id', req.params.id).maybeSingle(), 'Could not load allocation')
    if (!allocation) return res.status(404).json({ error: 'Allocation not found.' })
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(allocation.department_id)) return res.status(403).json({ error: 'Department access required.' })
    const endAt = new Date(req.body?.end_at || Date.now()).toISOString()
    if (!allocation.end_at && new Date(endAt) <= new Date(allocation.start_at)) return res.status(400).json({ error: 'End time must be after the allocation start.' })
    if (!allocation.end_at) {
      checkDb(await supabase.from('factory_machine_allocations').update({ end_at: endAt, updated_by: req.factory.userId }).eq('id', allocation.id), 'Could not end allocation')
      checkDb(await supabase.from('factory_allocation_events').insert({ allocation_id: allocation.id, employee_id: allocation.employee_id, event_type: 'ended', occurred_at: endAt, previous_machine_id: allocation.machine_id || allocation.work_area_id, reason: req.body?.reason || 'Allocation ended', user_id: req.factory.userId, idempotency_key: crypto.randomUUID() }), 'Could not record allocation event')
    }
    return res.json({ success: true })
  } catch (error) { return fail(res, error) }
})

router.post('/:id/void', supervisor, async (req, res) => {
  try {
    const reason = String(req.body?.reason || '').trim()
    if (reason.length < 3) return res.status(400).json({ error: 'Provide a reason to void this allocation.' })
    const allocation = checkDb(await supabase.from('factory_machine_allocations').select('*').eq('id', req.params.id).maybeSingle(), 'Could not load allocation')
    if (!allocation) return res.status(404).json({ error: 'Allocation not found.' })
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(allocation.department_id)) return res.status(403).json({ error: 'Department access required.' })
    const at = new Date().toISOString()
    checkDb(await supabase.from('factory_machine_allocations').update({ voided_at: at, voided_by: req.factory.userId, void_reason: reason, updated_by: req.factory.userId }).eq('id', allocation.id), 'Could not void allocation')
    checkDb(await supabase.from('factory_allocation_events').insert({ allocation_id: allocation.id, employee_id: allocation.employee_id, event_type: 'voided', occurred_at: at, previous_machine_id: allocation.machine_id || allocation.work_area_id, reason, user_id: req.factory.userId, idempotency_key: crypto.randomUUID() }), 'Could not record void event')
    return res.json({ success: true })
  } catch (error) { return fail(res, error) }
})

router.get('/history', view, async (req, res) => {
  try {
    const departments = scopeDepartments(req, req.query.department_id)
    let query = supabase.from('factory_allocation_events').select('*').order('occurred_at', { ascending: false }).limit(500)
    const events = checkDb(await query, 'Could not load allocation history') || []
    const ids = [...new Set(events.map((row) => row.employee_id))]
    const employeesQuery = supabase.from('factory_employees').select('id,full_name,department_id').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000'])
    if (departments) employeesQuery.in('department_id', departments)
    const employees = checkDb(await employeesQuery, 'Could not scope event history') || []
    const employeeMap = new Map(employees.map((row) => [row.id, row]))
    let scopedEvents = events.filter((row) => employeeMap.has(row.employee_id))
    if (req.query.employee_id) scopedEvents = scopedEvents.filter((row) => row.employee_id === req.query.employee_id)
    if (req.query.machine_id) scopedEvents = scopedEvents.filter((row) => row.new_machine_id === req.query.machine_id || row.previous_machine_id === req.query.machine_id)
    return res.json({ data: scopedEvents.map((row) => ({ ...row, employee_name: employeeMap.get(row.employee_id).full_name })) })
  } catch (error) { return fail(res, error) }
})

module.exports = router
