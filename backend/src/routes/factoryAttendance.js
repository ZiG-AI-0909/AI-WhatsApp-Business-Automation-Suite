'use strict'

const express = require('express')
const multer = require('multer')
const crypto = require('crypto')
const { supabase } = require('../database/supabaseClient')
const { requireFactoryAccess } = require('../factory/factoryAccess')
const { parseAttendanceCsv, validatePunches, idempotencyKey } = require('../factory/factoryAttendance')
const { currentShift, liveLabel } = require('../factory/factoryTime')

const router = express.Router()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } })
const attendanceAccess = requireFactoryAccess({ roles: ['admin', 'hr_attendance'] })
const { checkDb } = require('../factory/factoryService')
const { scopeDepartments } = require('./factoryRouteUtils')

function fail(res, error, message = 'Factory attendance request failed.') {
  console.error('[factory attendance]', error.message)
  return res.status(error.status || 500).json({ error: error.status ? error.message : message, code: error.code || 'FACTORY_ATTENDANCE_FAILED' })
}

router.get('/punches', attendanceAccess, async (req, res) => {
  try {
    let query = supabase.from('factory_attendance_punches').select('id,employee_id,punched_at,direction,source,source_event_id,created_at').order('punched_at', { ascending: false }).limit(500)
    if (req.query.employee_id) query = query.eq('employee_id', req.query.employee_id)
    const data = checkDb(await query, 'Could not load punches') || []
    if (!req.factory.isAdmin && data.length) {
      const employeeIds = [...new Set(data.map((row) => row.employee_id))]
      const employees = checkDb(await supabase.from('factory_employees').select('id,department_id').in('id', employeeIds), 'Could not check punch departments') || []
      const allowed = new Set(employees.filter((row) => req.factory.departmentIds.includes(row.department_id)).map((row) => row.id))
      return res.json({ data: data.filter((row) => allowed.has(row.employee_id)) })
    }
    return res.json({ data })
  } catch (error) { return fail(res, error) }
})

router.post('/csv/preview', attendanceAccess, upload.single('csv'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose a CSV file.' })
    const normalized = parseAttendanceCsv(req.file.buffer)
    const employeeQuery = supabase.from('factory_employees').select('id,employee_code,full_name,department_id,active').eq('active', true)
    const deptIds = scopeDepartments(req, req.body.department_id)
    if (deptIds) employeeQuery.in('department_id', deptIds)
    const employees = checkDb(await employeeQuery, 'Could not load employees for attendance preview') || []
    const employeeByCode = new Map(employees.map((employee) => [employee.employee_code.toUpperCase(), employee]))
    const rows = validatePunches(normalized, employeeByCode).map((row) => ({ ...row, source: 'csv', event_key: row.employee_id && row.normalized_punched_at && row.direction ? idempotencyKey({ ...row, source: 'csv' }) : null }))
    const token = crypto.createHash('sha256').update(req.file.buffer).digest('hex')
    return res.json({ data: rows, import_key: token, valid_count: rows.filter((row) => !row.errors.length).length, invalid_count: rows.filter((row) => row.errors.length).length, source_name: req.file.originalname.slice(0, 200) })
  } catch (error) { return fail(res, error, error.message || 'Could not preview CSV.') }
})

router.post('/csv/confirm', attendanceAccess, upload.single('csv'), async (req, res) => {
  try {
    const body = req.body || {}
    if (!req.file || !/^[a-f0-9]{64}$/.test(String(body.import_key || ''))) return res.status(400).json({ error: 'Re-select the previewed CSV to confirm the import.' })
    const actualKey = crypto.createHash('sha256').update(req.file.buffer).digest('hex')
    if (actualKey !== body.import_key) return res.status(409).json({ error: 'The CSV changed after preview. Create and review a new preview.', code: 'FACTORY_ATTENDANCE_PREVIEW_STALE' })
    const normalized = parseAttendanceCsv(req.file.buffer)
    const employeeQuery = supabase.from('factory_employees').select('id,employee_code,full_name,department_id,active').eq('active', true)
    const deptIds = scopeDepartments(req, body.department_id)
    if (deptIds) employeeQuery.in('department_id', deptIds)
    const employees = checkDb(await employeeQuery, 'Could not load employees for attendance import') || []
    const employeeByCode = new Map(employees.map((employee) => [employee.employee_code.toUpperCase(), employee]))
    const rows = validatePunches(normalized, employeeByCode)
    if (rows.some((row) => row.errors.length)) return res.status(400).json({ error: 'The CSV has invalid rows. Preview it again and fix the errors before confirming.' })
    const records = rows.map((row) => ({ employee_id: row.employee_id, punched_at: row.normalized_punched_at, direction: row.direction, source_event_id: row.source_event_id, event_key: idempotencyKey({ ...row, source: 'csv' }), raw: row.raw || {} }))
    const result = checkDb(await supabase.rpc('factory_import_attendance', { p_actor_id: req.factory.userId, p_import_key: body.import_key, p_source: 'csv', p_records: records }), 'Could not import attendance')
    const outsByEmployee = new Map()
    records.filter((record) => record.direction === 'out').forEach((record) => outsByEmployee.set(record.employee_id, record.punched_at))
    for (const [employeeId, outAt] of outsByEmployee) await supabase.rpc('factory_close_allocations', { p_employee_id: employeeId, p_at: outAt, p_actor_id: req.factory.userId, p_reason: 'Attendance out punch' })
    return res.json({ ...result, success: true })
  } catch (error) { return fail(res, error) }
})

router.post('/manual', attendanceAccess, async (req, res) => {
  try {
    const body = req.body || {}
    if (!body.employee_id || !['in', 'out'].includes(body.direction) || !Number.isFinite(new Date(body.punched_at).getTime())) return res.status(400).json({ error: 'Employee, valid date/time and in/out direction are required.' })
    const employee = checkDb(await supabase.from('factory_employees').select('id,department_id').eq('id', body.employee_id).maybeSingle(), 'Could not load employee')
    if (!employee) return res.status(404).json({ error: 'Employee not found.' })
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(employee.department_id)) return res.status(403).json({ error: 'Department access required.' })
    const time = new Date(body.punched_at).toISOString()
    const key = idempotencyKey({ source: 'manual', source_event_id: crypto.randomUUID(), employee_id: employee.id, normalized_punched_at: time, direction: body.direction })
    const record = { employee_id: employee.id, punched_at: time, direction: body.direction, event_key: key, raw: { note: String(body.reason || '').slice(0, 500), entered_by: req.factory.userId } }
    const importKey = crypto.createHash('sha256').update(key).digest('hex')
    const result = checkDb(await supabase.rpc('factory_import_attendance', { p_actor_id: req.factory.userId, p_import_key: importKey, p_source: 'manual', p_records: [record] }), 'Could not add manual punch')
    if (body.direction === 'out') await supabase.rpc('factory_close_allocations', { p_employee_id: employee.id, p_at: time, p_actor_id: req.factory.userId, p_reason: 'Manual attendance out punch' })
    return res.status(201).json({ success: true, ...result })
  } catch (error) { return fail(res, error) }
})

router.get('/', requireFactoryAccess(), async (req, res) => {
  try {
    let query = supabase.from('factory_attendance').select('*').order('shift_date', { ascending: false }).limit(1000)
    const departments = scopeDepartments(req, req.query.department_id)
    if (departments) query = query.in('department_id', departments)
    if (req.query.from) query = query.gte('shift_date', req.query.from)
    if (req.query.to) query = query.lte('shift_date', req.query.to)
    if (req.query.shift_id) query = query.eq('shift_id', req.query.shift_id)
    if (req.query.employee_id) query = query.eq('employee_id', req.query.employee_id)
    const rows = checkDb(await query, 'Could not load attendance') || []
    const ids = [...new Set(rows.map((row) => row.employee_id))]
    const [employees, shifts] = await Promise.all([
      ids.length ? supabase.from('factory_employees').select('id,employee_code,full_name,department_id,primary_role').in('id', ids) : { data: [] },
      supabase.from('factory_shifts').select('id,name,code,start_time,end_time,crosses_midnight'),
    ])
    const employeeMap = new Map((employees.data || []).map((row) => [row.id, row]))
    const shiftMap = new Map((shifts.data || []).map((row) => [row.id, row]))
    return res.json({ data: rows.map((row) => ({ ...row, employee: employeeMap.get(row.employee_id), shift: shiftMap.get(row.shift_id) })) })
  } catch (error) { return fail(res, error) }
})

router.get('/live', requireFactoryAccess(), async (req, res) => {
  try {
    const now = new Date()
    const closed = await supabase.rpc('factory_close_expired_allocations', { p_actor_id: req.factory.userId, p_now: now.toISOString() })
    if (closed.error) throw closed.error
    const activeShift = currentShift(now)
    const previousDate = new Date(`${activeShift.shiftDate}T00:00:00Z`); previousDate.setUTCDate(previousDate.getUTCDate() - 1)
    const [shiftResult, allShiftsResult, settingsResult, employeeResult, machineResult, attendanceResult] = await Promise.all([
      supabase.from('factory_shifts').select('*').eq('code', activeShift.shiftCode).single(),
      supabase.from('factory_shifts').select('*'),
      supabase.from('factory_settings').select('setting_value').eq('setting_key', 'missed_punch_cutoff_minutes').maybeSingle(),
      supabase.from('factory_employees').select('id,employee_code,full_name,department_id,primary_role').eq('active', true),
      supabase.from('factory_machines').select('id,department_id,machine_no,name,kind,operational_status,active').eq('active', true),
      supabase.from('factory_attendance').select('*').gte('shift_date', previousDate.toISOString().slice(0, 10)).lte('shift_date', activeShift.shiftDate).is('last_out_at', null),
    ])
    for (const result of [shiftResult, allShiftsResult, settingsResult, employeeResult, machineResult, attendanceResult]) if (result.error) throw result.error
    const shift = shiftResult.data
    const shiftMap = new Map((allShiftsResult.data || []).map((row) => [row.id, row]))
    const cutoffMinutes = Number(settingsResult.data?.setting_value ?? 60)
    const departments = scopeDepartments(req, req.query.department_id)
    const eligible = new Set((employeeResult.data || []).filter((row) => !departments || departments.includes(row.department_id)).map((row) => row.id))
    const attendanceRows = (attendanceResult.data || []).filter((row) => eligible.has(row.employee_id) && row.first_in_at)
    const machines = (machineResult.data || []).filter((row) => !departments || departments.includes(row.department_id))
    const attendanceIds = attendanceRows.map((row) => row.employee_id)
    const allocationsResult = attendanceIds.length ? await supabase.from('factory_machine_allocations').select('*').in('employee_id', attendanceIds).in('shift_id', [...shiftMap.keys()]).gte('shift_date', previousDate.toISOString().slice(0, 10)).lte('shift_date', activeShift.shiftDate).is('voided_at', null) : { data: [] }
    if (allocationsResult.error) throw allocationsResult.error
    const allocations = (allocationsResult.data || []).filter((row) => machines.some((machine) => machine.id === (row.machine_id || row.work_area_id)))
    const employeeMap = new Map((employeeResult.data || []).map((row) => [row.id, row]))
    const machineMap = new Map(machines.map((row) => [row.id, row]))
    const people = attendanceRows.map((attendance) => {
      const employee = employeeMap.get(attendance.employee_id)
      const personShift = shiftMap.get(attendance.shift_id)
      const shiftAllocations = allocations.filter((row) => row.employee_id === employee.id && row.shift_id === attendance.shift_id && row.shift_date === attendance.shift_date)
      const alloc = shiftAllocations.find((row) => !row.end_at && new Date(row.start_at) <= now)
      const lastEnded = shiftAllocations.filter((row) => row.end_at).sort((a, b) => new Date(b.end_at) - new Date(a.end_at))[0]
      const machine = alloc && machineMap.get(alloc.machine_id || alloc.work_area_id)
      const collaborators = alloc ? allocations.filter((row) => row.id !== alloc.id && !row.end_at && new Date(row.start_at) <= now && row.shift_id === alloc.shift_id && row.shift_date === alloc.shift_date && (row.machine_id || row.work_area_id) === (alloc.machine_id || alloc.work_area_id)).map((row) => ({ name: employeeMap.get(row.employee_id)?.full_name, role: row.assigned_role })) : []
      const shiftEndDate = new Date(`${attendance.shift_date}T${personShift.end_time}+05:30`)
      if (personShift.crosses_midnight) shiftEndDate.setUTCDate(shiftEndDate.getUTCDate() + 1)
      const status = liveLabel({ firstIn: attendance.first_in_at, lastOut: attendance.last_out_at, shiftEnd: shiftEndDate, now, cutoffMinutes })
      const elapsedMachine = alloc ? Math.max(0, Math.floor((now - new Date(alloc.start_at)) / 60000)) : null
      const unassignedSince = lastEnded && new Date(lastEnded.end_at) > new Date(attendance.first_in_at) ? lastEnded.end_at : attendance.first_in_at
      return { ...employee, shift: personShift, shift_date: attendance.shift_date, attendance_status: status, checked_in_at: attendance.first_in_at, worked_minutes: status === 'working' ? Math.floor((now - new Date(attendance.first_in_at)) / 60000) : attendance.worked_minutes, machine: machine ? { ...machine, allocated_at: alloc.start_at, elapsed_minutes: elapsedMachine } : null, collaborators, unassigned_since: unassignedSince, unassigned_minutes: alloc || status !== 'working' ? 0 : Math.max(0, Math.floor((now - new Date(unassignedSince)) / 60000)) }
    })
    const currentPeople = people.filter((person) => person.attendance_status === 'working')
    const activeMachineIds = new Set(currentPeople.filter((person) => person.machine && person.primary_role === 'operator').map((person) => person.machine.id))
    const byDepartment = new Map()
    for (const person of people) { const list = byDepartment.get(person.department_id) || []; list.push(person); byDepartment.set(person.department_id, list) }
    const runningNoOperator = machines.filter((machine) => machine.operational_status === 'running' && !activeMachineIds.has(machine.id)).length
    return res.json({ data: { now: now.toISOString(), shift, shift_date: activeShift.shiftDate, cutoff_minutes: cutoffMinutes, people, present_now: currentPeople.length, on_machines: currentPeople.filter((person) => person.machine).length, unassigned: currentPeople.filter((person) => !person.machine).length, running_without_operator: runningNoOperator, under_maintenance: machines.filter((machine) => machine.operational_status === 'under_maintenance').length, departments: [...byDepartment].map(([department_id, rows]) => ({ department_id, people: rows })), machines: machines.map((machine) => ({ ...machine, people: currentPeople.filter((person) => person.machine?.id === machine.id) })) } })
  } catch (error) { return fail(res, error, 'Could not load the live shift.') }
})

router.patch('/live-settings', requireFactoryAccess({ adminOnly: true }), async (req, res) => {
  try {
    const minutes = Number(req.body?.missed_punch_cutoff_minutes)
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return res.status(400).json({ error: 'Cut-off must be a whole number between 0 and 1440 minutes.' })
    const result = await supabase.from('factory_settings').upsert({ setting_key: 'missed_punch_cutoff_minutes', setting_value: minutes, updated_by: req.factory.userId, updated_at: new Date().toISOString() }, { onConflict: 'setting_key' }).select().single()
    if (result.error) throw result.error
    return res.json({ success: true, missed_punch_cutoff_minutes: minutes })
  } catch (error) { return fail(res, error) }
})

module.exports = router
