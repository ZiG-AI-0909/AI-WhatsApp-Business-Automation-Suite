'use strict'

const express = require('express')
const multer = require('multer')
const crypto = require('crypto')
const { supabase } = require('../database/supabaseClient')
const { requireFactoryAccess } = require('../factory/factoryAccess')
const { parseAttendanceCsv, validatePunches, idempotencyKey } = require('../factory/factoryAttendance')
const { currentShift, liveLabel, clipInterval } = require('../factory/factoryTime')
const { complianceFor, complianceRules, summarizeMonth, IST } = require('../factory/factoryCompliance')
const ExcelJS = require('exceljs')

const router = express.Router()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } })
const attendanceAccess = requireFactoryAccess({ roles: ['admin', 'hr_attendance'] })
const { checkDb } = require('../factory/factoryService')
const { scopeDepartments } = require('./factoryRouteUtils')


const fmtIST = (value) => value ? new Intl.DateTimeFormat('en-IN', { timeZone: IST, dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : ''
const dayIST = (value) => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(value)

async function readSetting(key, fallback = null) {
  const { data, error } = await supabase.from('factory_settings').select('setting_value').eq('setting_key', key).maybeSingle()
  if (error) throw error
  return data ? data.setting_value : fallback
}

async function allShifts() {
  const result = await supabase.from('factory_shifts').select('*').order('start_time')
  if (result.error) throw result.error
  return result.data || []
}

function scopedEmployeeQuery(req, departmentId) {
  const departments = scopeDepartments(req, departmentId)
  const query = supabase.from('factory_employees').select('id,employee_code,full_name,department_id,primary_role,active').eq('active', true).order('full_name')
  if (Array.isArray(departments)) {
    if (!departments.length) return { empty: true, query }
    return { empty: false, query: query.in('department_id', departments) }
  }
  return { empty: false, query }
}

async function historyRows(req, { from, to, shiftId, employeeId, departmentId, status, now = new Date(), includeAbsent = true }) {
  const shifts = await allShifts()
  const shiftMap = new Map(shifts.map((shift) => [shift.id, shift]))
  const cutoffMinutes = Number(await readSetting('missed_punch_cutoff_minutes', 60) || 0)
  const { empty, query } = scopedEmployeeQuery(req, departmentId)
  if (empty) return { data: [], shifts, rules_configured: false, cutoff_minutes: cutoffMinutes }
  const employeeResult = await query
  if (employeeResult.error) throw employeeResult.error
  const employees = (employeeResult.data || []).filter((employee) => !employeeId || employee.id === employeeId)

  let attendanceQuery = supabase.from('factory_attendance').select('*').order('shift_date', { ascending: false }).limit(3000)
  const departments = scopeDepartments(req, departmentId)
  if (Array.isArray(departments)) attendanceQuery = attendanceQuery.in('department_id', departments)
  if (from) attendanceQuery = attendanceQuery.gte('shift_date', from)
  if (to) attendanceQuery = attendanceQuery.lte('shift_date', to)
  if (shiftId) attendanceQuery = attendanceQuery.eq('shift_id', shiftId)
  if (employeeId) attendanceQuery = attendanceQuery.eq('employee_id', employeeId)
  const attendanceResult = await attendanceQuery
  if (attendanceResult.error) throw attendanceResult.error
  const rawRows = attendanceResult.data || []
  const employeeMap = new Map(employees.map((employee) => [employee.id, employee]))
  const employeeIds = [...new Set([...employees.map((row) => row.id), ...rawRows.map((row) => row.employee_id)])]
  const rangeStart = from || to
  const rangeEnd = to || from
  const allocationsResult = employeeIds.length && rangeStart ? await supabase.from('factory_machine_allocations')
    .select('employee_id,shift_id,shift_date,start_at,end_at,machine_id,work_area_id,voided_at')
    .in('employee_id', employeeIds).gte('shift_date', rangeStart).lte('shift_date', rangeEnd).is('voided_at', null) : { data: [], error: null }
  if (allocationsResult.error) throw allocationsResult.error
  const allocations = allocationsResult.data || []
  const machineByKey = new Map()
  for (const allocation of allocations) {
    const key = `${allocation.employee_id}:${allocation.shift_id}:${allocation.shift_date}`
    const attendance = rawRows.find((row) => row.employee_id === allocation.employee_id && row.shift_id === allocation.shift_id && row.shift_date === allocation.shift_date)
    const clipped = attendance?.first_in_at && attendance?.last_out_at
      ? clipInterval(allocation.start_at, allocation.end_at || attendance.last_out_at, attendance.first_in_at, attendance.last_out_at)
      : null
    const span = clipped ? clipped.minutes : Math.max(0, Math.floor(((allocation.end_at ? new Date(allocation.end_at) : now) - new Date(allocation.start_at)) / 60000))
    machineByKey.set(key, (machineByKey.get(key) || 0) + span)
  }

  let rows = rawRows.map((row) => {
    const shift = shiftMap.get(row.shift_id)
    const compliance = complianceFor({ firstIn: row.first_in_at, lastOut: row.last_out_at, shift, shiftDate: row.shift_date, now, cutoffMinutes })
    return { ...row, employee: employeeMap.get(row.employee_id) || null, shift: shift || null, compliance, status: compliance.status, flags: compliance.flags, machine_minutes: machineByKey.get(`${row.employee_id}:${row.shift_id}:${row.shift_date}`) || 0 }
  })

  if (includeAbsent && from && from === to && shiftId) {
    const absentShift = shiftMap.get(shiftId)
    for (const employee of employees) {
      if (employeeId && employee.id !== employeeId) continue
      if (rows.some((row) => row.employee_id === employee.id)) continue
      if (!absentShift) continue
      const compliance = complianceFor({ firstIn: null, lastOut: null, shift: absentShift, shiftDate: from, now, cutoffMinutes })
      rows.push({
        id: null, employee_id: employee.id, department_id: employee.department_id, shift_id: null, shift_date: from,
        first_in_at: null, last_out_at: null, worked_minutes: null, attendance_status: 'absent',
        employee, shift: absentShift, compliance, status: 'absent', flags: ['absent'], machine_minutes: 0,
      })
    }
  }

  if (status) rows = rows.filter((row) => row.status === status || (row.flags || []).includes(status))
  rows.sort((a, b) => String(b.shift_date).localeCompare(String(a.shift_date)) || String(a.employee?.full_name || '').localeCompare(String(b.employee?.full_name || '')))
  const relevantShifts = shiftId ? [shiftMap.get(shiftId)].filter(Boolean) : shifts
  const probe = { start_time: '06:00', end_time: '18:00', crosses_midnight: false, regular_minutes: 1, grace_minutes: 0, early_out_tolerance_minutes: 0 }
  const rulesConfigured = relevantShifts.length ? relevantShifts.every((shift) => complianceFor({ firstIn: '2000-01-01T06:00:00+05:30', lastOut: '2000-01-01T18:00:00+05:30', shift: { ...probe, ...shift }, shiftDate: '2000-01-01' }).configured) : false
  return { data: rows, shifts, rules_configured: rulesConfigured, cutoff_minutes: cutoffMinutes }
}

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
    const from = req.query.from || req.query.date || req.query.shift_date || null
    const to = req.query.to || from
    return res.json(await historyRows(req, {
      from, to, shiftId: req.query.shift_id || null, employeeId: req.query.employee_id || null,
      departmentId: req.query.department_id || null, status: req.query.status || null, includeAbsent: false,
    }))
  } catch (error) { return fail(res, error) }
})

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const dateValue = /^\d{4}-\d{2}-\d{2}$/

router.get('/history', requireFactoryAccess(), async (req, res) => {
  try {
    const from = String(req.query.from || req.query.date || dayIST(new Date())).slice(0, 10)
    const to = String(req.query.to || from).slice(0, 10)
    if (!dateValue.test(from) || !dateValue.test(to) || from > to) return res.status(400).json({ error: 'Choose a valid date range.' })
    return res.json(await historyRows(req, {
      from, to, shiftId: req.query.shift_id || null, employeeId: req.query.employee_id || null,
      departmentId: req.query.department_id || null, status: req.query.status || null,
    }))
  } catch (error) { return fail(res, error) }
})

router.get('/history.xlsx', requireFactoryAccess(), async (req, res) => {
  try {
    const from = String(req.query.from || req.query.date || dayIST(new Date())).slice(0, 10)
    const to = String(req.query.to || from).slice(0, 10)
    if (!dateValue.test(from) || !dateValue.test(to) || from > to) return res.status(400).json({ error: 'Choose a valid date range.' })
    const payload = await historyRows(req, {
      from, to, shiftId: req.query.shift_id || null, employeeId: req.query.employee_id || null,
      departmentId: req.query.department_id || null, status: req.query.status || null,
    })
    const workbook = new ExcelJS.Workbook()
    workbook.creator = 'Sudarshan Pipes'
    const sheet = workbook.addWorksheet('Attendance')
    const departments = checkDb(await supabase.from('factory_departments').select('id,name'), 'Could not load departments') || []
    const departmentMap = new Map(departments.map((row) => [row.id, row.name]))
    sheet.columns = [
      { header: 'Employee code', key: 'code', width: 18 }, { header: 'Employee', key: 'name', width: 28 },
      { header: 'Department', key: 'department', width: 24 }, { header: 'Shift date', key: 'date', width: 13 },
      { header: 'Shift', key: 'shift', width: 16 }, { header: 'IN (IST)', key: 'in', width: 20 },
      { header: 'OUT (IST)', key: 'out', width: 20 }, { header: 'Worked hours', key: 'worked', width: 14 },
      { header: 'Late (min)', key: 'late', width: 12 }, { header: 'Early (min)', key: 'early', width: 12 },
      { header: 'Status', key: 'status', width: 18 }, { header: 'Machine time (h)', key: 'machine', width: 16 },
    ]
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17365D' } }
    for (const row of payload.data) sheet.addRow({
      code: row.employee?.employee_code || '', name: row.employee?.full_name || '', department: departmentMap.get(row.department_id) || '',
      date: row.shift_date, shift: row.shift?.name || '', in: fmtIST(row.first_in_at), out: fmtIST(row.last_out_at),
      worked: row.worked_minutes == null ? '' : Math.round(row.worked_minutes / 6) / 10,
      late: row.compliance?.late_minutes ?? '', early: row.compliance?.early_minutes ?? '',
      status: row.status ? row.status.replaceAll('_', ' ') : 'Rules not configured',
      machine: row.machine_minutes == null ? '' : Math.round(row.machine_minutes / 6) / 10,
    })
    sheet.views = [{ state: 'frozen', ySplit: 1 }]
    sheet.autoFilter = { from: 'A1', to: 'L1' }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="factory-attendance-${from}-to-${to}.xlsx"`)
    await workbook.xlsx.write(res)
    return res.end()
  } catch (error) { return fail(res, error) }
})

router.get('/employee/:id/history', requireFactoryAccess(), async (req, res) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Invalid employee identifier.' })
    const month = String(req.query.month || dayIST(new Date()).slice(0, 7))
    if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'Choose a valid month.' })
    const employee = checkDb(await supabase.from('factory_employees').select('id,employee_code,full_name,department_id,primary_role').eq('id', req.params.id).maybeSingle(), 'Could not load employee')
    if (!employee) return res.status(404).json({ error: 'Employee not found.' })
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(employee.department_id)) return res.status(403).json({ error: 'Department access required.' })
    const [year, monthNo] = month.split('-').map(Number)
    const daysInMonth = new Date(Date.UTC(year, monthNo, 0)).getUTCDate()
    const from = `${month}-01`
    const to = `${month}-${String(daysInMonth).padStart(2, '0')}`
    const payload = await historyRows(req, { from, to, employeeId: employee.id, includeAbsent: false })
    const byDate = new Map(payload.data.filter((row) => row.shift_date >= from && row.shift_date <= to).map((row) => [row.shift_date, row]))
    const days = Array.from({ length: daysInMonth }, (_, index) => {
      const date = `${month}-${String(index + 1).padStart(2, '0')}`
      return byDate.get(date) || { employee_id: employee.id, shift_date: date, first_in_at: null, last_out_at: null, worked_minutes: null, status: 'absent', flags: ['absent'], compliance: { configured: payload.rules_configured }, machine_minutes: 0 }
    })
    const summary = summarizeMonth(days.filter((row) => row.first_in_at))
    summary.days = daysInMonth
    if (!payload.rules_configured) summary.rules_configured = false
    return res.json({ employee, month, days, summary, rules_configured: payload.rules_configured })
  } catch (error) { return fail(res, error) }
})

router.get('/live', requireFactoryAccess(), async (req, res) => {
  try {
    const now = new Date()
    const closed = await supabase.rpc('factory_close_expired_allocations', { p_actor_id: req.factory.userId, p_now: now.toISOString() })
    if (closed.error) throw closed.error
    const activeShift = currentShift(now)
    const previousDate = new Date(`${activeShift.shiftDate}T00:00:00Z`); previousDate.setUTCDate(previousDate.getUTCDate() - 1)
    const [shiftResult, allShiftsResult, settingsResult, employeeResult, machineResult, attendanceResult, punchResult] = await Promise.all([
      supabase.from('factory_shifts').select('*').eq('code', activeShift.shiftCode).single(),
      supabase.from('factory_shifts').select('*'),
      supabase.from('factory_settings').select('setting_key,setting_value').in('setting_key', ['missed_punch_cutoff_minutes', 'hr_sync_stale_minutes']),
      supabase.from('factory_employees').select('id,employee_code,full_name,department_id,primary_role').eq('active', true),
      supabase.from('factory_machines').select('id,department_id,machine_no,name,kind,operational_status,active').eq('active', true),
      supabase.from('factory_attendance').select('*').gte('shift_date', previousDate.toISOString().slice(0, 10)).lte('shift_date', activeShift.shiftDate),
      supabase.from('factory_attendance_punches').select('punched_at,created_at').order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    for (const result of [shiftResult, allShiftsResult, settingsResult, employeeResult, machineResult, attendanceResult, punchResult]) if (result.error && result.error.code !== 'PGRST116') throw result.error
    const shift = shiftResult.data
    const shiftMap = new Map((allShiftsResult.data || []).map((row) => [row.id, row]))
    const settings = new Map((settingsResult.data || []).map((row) => [row.setting_key, row.setting_value]))
    const cutoffMinutes = Number(settings.get('missed_punch_cutoff_minutes') ?? 60)
    const syncStaleMinutes = Number(settings.get('hr_sync_stale_minutes') ?? 120)
    const departments = scopeDepartments(req, req.query.department_id)
    const eligibleEmployees = (employeeResult.data || []).filter((row) => !departments || departments.includes(row.department_id))
    const eligible = new Set(eligibleEmployees.map((row) => row.id))
    const allAttendanceRows = (attendanceResult.data || []).filter((row) => eligible.has(row.employee_id))
    const attendanceRows = allAttendanceRows.filter((row) => row.first_in_at && !row.last_out_at)
    const machines = (machineResult.data || []).filter((row) => !departments || departments.includes(row.department_id))
    const attendanceIds = attendanceRows.map((row) => row.employee_id)
    const allocationsResult = attendanceIds.length ? await supabase.from('factory_machine_allocations').select('*').in('employee_id', attendanceIds).in('shift_id', [...shiftMap.keys()]).gte('shift_date', previousDate.toISOString().slice(0, 10)).lte('shift_date', activeShift.shiftDate).is('voided_at', null) : { data: [] }
    if (allocationsResult.error) throw allocationsResult.error
    const allocations = (allocationsResult.data || []).filter((row) => machines.some((machine) => machine.id === (row.machine_id || row.work_area_id)))
    const employeeMap = new Map(eligibleEmployees.map((row) => [row.id, row]))
    const machineMap = new Map(machines.map((row) => [row.id, row]))
    const shiftStartFor = (attendance) => new Date(`${attendance.shift_date}T${shiftMap.get(attendance.shift_id).start_time}+05:30`)
    const shiftEndFor = (attendance) => {
      const end = new Date(`${attendance.shift_date}T${shiftMap.get(attendance.shift_id).end_time}+05:30`)
      if (shiftMap.get(attendance.shift_id)?.crosses_midnight) end.setUTCDate(end.getUTCDate() + 1)
      return end
    }
    const people = attendanceRows.map((attendance) => {
      const employee = employeeMap.get(attendance.employee_id)
      const personShift = shiftMap.get(attendance.shift_id)
      const shiftAllocations = allocations.filter((row) => row.employee_id === employee.id && row.shift_id === attendance.shift_id && row.shift_date === attendance.shift_date)
      const alloc = shiftAllocations.find((row) => !row.end_at && new Date(row.start_at) <= now)
      const lastEnded = shiftAllocations.filter((row) => row.end_at).sort((a, b) => new Date(b.end_at) - new Date(a.end_at))[0]
      const machine = alloc && machineMap.get(alloc.machine_id || alloc.work_area_id)
      const collaborators = alloc ? allocations.filter((row) => row.id !== alloc.id && !row.end_at && new Date(row.start_at) <= now && row.shift_id === alloc.shift_id && row.shift_date === alloc.shift_date && (row.machine_id || row.work_area_id) === (alloc.machine_id || alloc.work_area_id)).map((row) => ({ name: employeeMap.get(row.employee_id)?.full_name, role: row.assigned_role })) : []
      const shiftStartDate = shiftStartFor(attendance)
      const shiftEndDate = shiftEndFor(attendance)
      const status = liveLabel({ firstIn: attendance.first_in_at, lastOut: attendance.last_out_at, shiftEnd: shiftEndDate, now, cutoffMinutes })
      const lateMinutes = Math.max(0, Math.floor((new Date(attendance.first_in_at) - shiftStartDate) / 60000))
      const rules = complianceRules(personShift)
      const isLate = rules.configured ? lateMinutes > rules.late_in_tolerance_minutes : null
      const elapsedMachine = alloc ? Math.max(0, Math.floor((now - new Date(alloc.start_at)) / 60000)) : null
      const unassignedSince = lastEnded && new Date(lastEnded.end_at) > new Date(attendance.first_in_at) ? lastEnded.end_at : attendance.first_in_at
      return {
        ...employee, shift: personShift, shift_date: attendance.shift_date, attendance_status: status,
        checked_in_at: attendance.first_in_at, worked_minutes: status === 'working' ? Math.floor((now - new Date(attendance.first_in_at)) / 60000) : attendance.worked_minutes,
        machine: machine ? { ...machine, allocated_at: alloc.start_at, elapsed_minutes: elapsedMachine } : null, collaborators,
        unassigned_since: unassignedSince, unassigned_minutes: alloc || status !== 'working' ? 0 : Math.max(0, Math.floor((now - new Date(unassignedSince)) / 60000)),
        shift_start_at: shiftStartDate.toISOString(), expected_finish_at: shiftEndDate.toISOString(),
        minutes_remaining: Math.max(0, Math.round((shiftEndDate - now) / 60000)), minutes_overdue: Math.max(0, Math.round((now - shiftEndDate) / 60000)),
        late_minutes: lateMinutes, is_late: isLate, compliance_flags: isLate ? ['late_arrival'] : [], compliance_configured: rules.configured,
      }
    })
    const currentPeople = people.filter((person) => person.attendance_status === 'working')
    const activeMachineIds = new Set(currentPeople.filter((person) => person.machine && person.primary_role === 'operator').map((person) => person.machine.id))
    const activeRowIds = new Set(allAttendanceRows.filter((row) => row.shift_id === shift?.id && row.shift_date === activeShift.shiftDate).map((row) => row.employee_id))
    const shiftStart = shift ? new Date(`${activeShift.shiftDate}T${shift.start_time}+05:30`) : null
    const notArrived = shiftStart && now >= shiftStart ? eligibleEmployees.filter((employee) => !activeRowIds.has(employee.id)).map((employee) => ({
      ...employee, shift_date: activeShift.shiftDate, shift, expected_start_at: shiftStart.toISOString(),
      late_minutes: Math.max(0, Math.floor((now - shiftStart) / 60000)), is_late: null,
    })) : []
    const byDepartment = new Map()
    for (const person of people) { const list = byDepartment.get(person.department_id) || []; list.push(person); byDepartment.set(person.department_id, list) }
    const runningNoOperator = machines.filter((machine) => machine.operational_status === 'running' && !activeMachineIds.has(machine.id)).length
    const lastSyncAt = punchResult.data?.created_at || punchResult.data?.punched_at || null
    const syncStale = lastSyncAt ? (now - new Date(lastSyncAt)) > syncStaleMinutes * 60000 : Boolean(attendanceRows.length)
    return res.json({ data: {
      now: now.toISOString(), shift, shift_date: activeShift.shiftDate, cutoff_minutes: cutoffMinutes,
      rules_configured: shift ? complianceRules(shift).configured : false,
      people, present_now: currentPeople.length, on_machines: currentPeople.filter((person) => person.machine).length,
      unassigned: currentPeople.filter((person) => !person.machine).length, running_without_operator: runningNoOperator,
      under_maintenance: machines.filter((machine) => machine.operational_status === 'under_maintenance').length,
      late_arrivals: currentPeople.filter((person) => person.is_late).length,
      awaiting_punch: people.filter((person) => person.attendance_status === 'awaiting_punch').length,
      missed_punch: people.filter((person) => person.attendance_status === 'missed_punch').length,
      not_arrived: notArrived, last_sync_at: lastSyncAt, sync_stale: syncStale, sync_stale_minutes: syncStaleMinutes,
      departments: [...byDepartment].map(([department_id, rows]) => ({ department_id, people: rows })),
      machines: machines.map((machine) => ({ ...machine, people: currentPeople.filter((person) => person.machine?.id === machine.id) })),
    } })
  } catch (error) { return fail(res, error, 'Could not load the live shift.') }
})

router.patch('/live-settings', requireFactoryAccess({ adminOnly: true }), async (req, res) => {
  try {
    const updates = {}
    if (Object.hasOwn(req.body || {}, 'missed_punch_cutoff_minutes')) updates.missed_punch_cutoff_minutes = Number(req.body.missed_punch_cutoff_minutes)
    if (Object.hasOwn(req.body || {}, 'hr_sync_stale_minutes')) updates.hr_sync_stale_minutes = Number(req.body.hr_sync_stale_minutes)
    if (!Object.keys(updates).length) return res.status(400).json({ error: 'No setting supplied.' })
    for (const [key, value] of Object.entries(updates)) if (!Number.isInteger(value) || value < 0 || value > 1440) return res.status(400).json({ error: `${key.replaceAll('_', ' ')} must be a whole number between 0 and 1440 minutes.` })
    const rows = Object.entries(updates).map(([setting_key, setting_value]) => ({ setting_key, setting_value, updated_by: req.factory.userId, updated_at: new Date().toISOString() }))
    const result = await supabase.from('factory_settings').upsert(rows, { onConflict: 'setting_key' }).select()
    if (result.error) throw result.error
    return res.json({ success: true, ...updates })
  } catch (error) { return fail(res, error) }
})


router.get('/corrections', requireFactoryAccess(), async (req, res) => {
  try {
    let query = supabase.from('factory_attendance_corrections').select('*').order('created_at', { ascending: false }).limit(300)
    if (req.query.status) query = query.eq('status', req.query.status)
    const rows = checkDb(await query, 'Could not load corrections') || []
    const employeeIds = [...new Set(rows.map((row) => row.employee_id))]
    const employees = employeeIds.length ? checkDb(await supabase.from('factory_employees').select('id,employee_code,full_name,department_id').in('id', employeeIds), 'Could not load employees') || [] : []
    const employeeMap = new Map(employees.map((row) => [row.id, row]))
    const visible = rows.filter((row) => req.factory.isAdmin || req.factory.departmentIds.includes(employeeMap.get(row.employee_id)?.department_id))
    return res.json({ data: visible.map((row) => ({ ...row, employee: employeeMap.get(row.employee_id) || null })) })
  } catch (error) { return fail(res, error) }
})

router.post('/corrections', attendanceAccess, async (req, res) => {
  try {
    const body = req.body || {}
    if (!UUID.test(String(body.attendance_id || ''))) return res.status(400).json({ error: 'Choose an attendance record.' })
    const reason = String(body.reason || '').trim()
    if (reason.length < 3) return res.status(400).json({ error: 'A reason is required for every correction.' })
    const firstIn = body.first_in_at ? new Date(body.first_in_at) : null
    const lastOut = body.last_out_at ? new Date(body.last_out_at) : null
    if ((firstIn && !Number.isFinite(firstIn.getTime())) || (lastOut && !Number.isFinite(lastOut.getTime()))) return res.status(400).json({ error: 'Enter valid IN and OUT times.' })
    if (firstIn && lastOut && lastOut <= firstIn) return res.status(400).json({ error: 'OUT must be after IN.' })
    const row = checkDb(await supabase.from('factory_attendance').select('id,employee_id,shift_id,shift_date,first_in_at,last_out_at').eq('id', body.attendance_id).maybeSingle(), 'Could not load attendance')
    if (!row) return res.status(404).json({ error: 'Attendance record not found.' })
    const employee = checkDb(await supabase.from('factory_employees').select('id,department_id').eq('id', row.employee_id).maybeSingle(), 'Could not load employee')
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(employee?.department_id)) return res.status(403).json({ error: 'Department access required.' })
    const corrected = { first_in_at: firstIn ? firstIn.toISOString() : null, last_out_at: lastOut ? lastOut.toISOString() : null }
    if (String(row.first_in_at || '') === String(corrected.first_in_at || '') && String(row.last_out_at || '') === String(corrected.last_out_at || '')) return res.status(400).json({ error: 'Change an IN or OUT time before requesting a correction.' })
    const inserted = checkDb(await supabase.from('factory_attendance_corrections').insert({
      attendance_id: row.id, employee_id: row.employee_id, shift_id: row.shift_id, shift_date: row.shift_date,
      original_values: { first_in_at: row.first_in_at, last_out_at: row.last_out_at }, corrected_values: corrected,
      reason, requested_by: req.factory.userId,
    }).select().single(), 'Could not request correction')
    return res.status(201).json({ correction: inserted })
  } catch (error) { return fail(res, error) }
})

router.post('/corrections/:id/approve', requireFactoryAccess({ roles: ['admin', 'hr_attendance'] }), async (req, res) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Invalid correction identifier.' })
    const correction = checkDb(await supabase.from('factory_attendance_corrections').select('*').eq('id', req.params.id).maybeSingle(), 'Could not load correction')
    if (!correction) return res.status(404).json({ error: 'Correction not found.' })
    if (correction.status !== 'pending') return res.status(409).json({ error: 'This correction has already been decided.' })
    if (correction.requested_by === req.factory.userId) return res.status(409).json({ error: 'A correction must be approved by someone other than the requester.' })
    const employee = checkDb(await supabase.from('factory_employees').select('department_id').eq('id', correction.employee_id).maybeSingle(), 'Could not load employee')
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(employee?.department_id)) return res.status(403).json({ error: 'Department access required.' })
    const firstIn = correction.corrected_values.first_in_at
    const lastOut = correction.corrected_values.last_out_at
    const worked = firstIn && lastOut ? Math.max(0, Math.floor((new Date(lastOut) - new Date(firstIn)) / 60000)) : null
    const updated = checkDb(await supabase.from('factory_attendance').update({
      first_in_at: firstIn, last_out_at: lastOut, worked_minutes: worked,
      attendance_status: lastOut ? 'complete' : 'missed_punch', updated_at: new Date().toISOString(),
    }).eq('id', correction.attendance_id).select().single(), 'Could not apply correction')
    const approved = checkDb(await supabase.from('factory_attendance_corrections').update({
      status: 'approved', approved_by: req.factory.userId, approved_at: new Date().toISOString(),
      decision_reason: String(req.body?.decision_reason || '').slice(0, 500) || null, updated_at: new Date().toISOString(),
    }).eq('id', correction.id).select().single(), 'Could not approve correction')
    return res.json({ correction: approved, attendance: updated })
  } catch (error) { return fail(res, error) }
})

router.post('/corrections/:id/reject', requireFactoryAccess({ roles: ['admin', 'hr_attendance'] }), async (req, res) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Invalid correction identifier.' })
    const correction = checkDb(await supabase.from('factory_attendance_corrections').select('*').eq('id', req.params.id).maybeSingle(), 'Could not load correction')
    if (!correction) return res.status(404).json({ error: 'Correction not found.' })
    if (correction.status !== 'pending') return res.status(409).json({ error: 'This correction has already been decided.' })
    if (correction.requested_by === req.factory.userId) return res.status(409).json({ error: 'A correction must be decided by someone other than the requester.' })
    const rejected = checkDb(await supabase.from('factory_attendance_corrections').update({
      status: 'rejected', approved_by: req.factory.userId, approved_at: new Date().toISOString(),
      decision_reason: String(req.body?.decision_reason || '').slice(0, 500) || null, updated_at: new Date().toISOString(),
    }).eq('id', correction.id).select().single(), 'Could not reject correction')
    return res.json({ correction: rejected })
  } catch (error) { return fail(res, error) }
})

router.get('/punch-sources', requireFactoryAccess({ adminOnly: true }), async (_req, res) => {
  try {
    const rows = checkDb(await supabase.from('factory_punch_sources').select('id,name,department_id,active,created_by,created_at,last_used_at').order('created_at', { ascending: false }), 'Could not load punch sources') || []
    return res.json({ data: rows })
  } catch (error) { return fail(res, error) }
})

router.post('/punch-sources', requireFactoryAccess({ adminOnly: true }), async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim()
    if (name.length < 2 || name.length > 80) return res.status(400).json({ error: 'Enter a source name between 2 and 80 characters.' })
    const apiKey = crypto.randomBytes(32).toString('hex')
    const row = checkDb(await supabase.from('factory_punch_sources').insert({
      name, key_hash: crypto.createHash('sha256').update(apiKey).digest('hex'),
      department_id: req.body?.department_id || null, created_by: req.factory.userId,
    }).select('id,name,department_id,active,created_at').single(), 'Could not create punch source')
    return res.status(201).json({ source: row, api_key: apiKey })
  } catch (error) { return fail(res, error) }
})

router.patch('/punch-sources/:id', requireFactoryAccess({ adminOnly: true }), async (req, res) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'Invalid source identifier.' })
    const row = checkDb(await supabase.from('factory_punch_sources').update({ active: Boolean(req.body?.active) }).eq('id', req.params.id).select('id,name,active').single(), 'Could not update punch source')
    return res.json({ source: row })
  } catch (error) { return fail(res, error) }
})

module.exports = router

