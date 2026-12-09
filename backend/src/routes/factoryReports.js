'use strict'

const express = require('express')
const ExcelJS = require('exceljs')
const { supabase } = require('../database/supabaseClient')
const { requireFactoryAccess } = require('../factory/factoryAccess')
const { checkDb } = require('../factory/factoryService')
const { scopeDepartments } = require('./factoryRouteUtils')
const { allocationReport } = require('../factory/factoryAllocation')

const router = express.Router()
const view = requireFactoryAccess()

function fail(res, error) {
  console.error('[factory reports]', error.message)
  return res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not generate the factory report.', code: error.code || 'FACTORY_REPORT_FAILED' })
}

async function getReport(req) {
  const from = req.query.from || new Date().toISOString().slice(0, 10)
  const to = req.query.to || from
  const datePattern = /^\d{4}-\d{2}-\d{2}$/
  if (!datePattern.test(from) || !datePattern.test(to) || from > to) { const error = new Error('Choose a valid date range.'); error.status = 400; throw error }
  const departments = scopeDepartments(req, req.query.department_id)
  let allocationsQuery = supabase.from('factory_machine_allocations').select('*').is('voided_at', null).lte('shift_date', to).gte('shift_date', from).order('start_at')
  let attendanceQuery = supabase.from('factory_attendance').select('*').gte('shift_date', from).lte('shift_date', to)
  if (departments) { allocationsQuery = allocationsQuery.in('department_id', departments); attendanceQuery = attendanceQuery.in('department_id', departments) }
  if (req.query.shift_id) { allocationsQuery = allocationsQuery.eq('shift_id', req.query.shift_id); attendanceQuery = attendanceQuery.eq('shift_id', req.query.shift_id) }
  if (req.query.machine_id) {
    if (!/^[0-9a-f-]{36}$/i.test(req.query.machine_id)) { const error = new Error('Choose a valid machine.'); error.status = 400; throw error }
    allocationsQuery = allocationsQuery.or(`machine_id.eq.${req.query.machine_id},work_area_id.eq.${req.query.machine_id}`)
  }
  if (req.query.employee_id) { allocationsQuery = allocationsQuery.eq('employee_id', req.query.employee_id); attendanceQuery = attendanceQuery.eq('employee_id', req.query.employee_id) }
  const departmentQuery = supabase.from('factory_departments').select('id,name')
  if (departments) departmentQuery.in('id', departments)
  const [allocationResult, attendanceResult, employeesResult, machinesResult, shiftsResult, departmentsResult] = await Promise.all([allocationsQuery, attendanceQuery, supabase.from('factory_employees').select('id,employee_code,full_name,department_id,primary_role'), supabase.from('factory_machines').select('id,machine_no,name,kind'), supabase.from('factory_shifts').select('id,name,code'), departmentQuery])
  for (const result of [allocationResult, attendanceResult, employeesResult, machinesResult, shiftsResult, departmentsResult]) if (result.error) throw result.error
  const employeeMap = new Map((employeesResult.data || []).map((row) => [row.id, row]))
  const machineMap = new Map((machinesResult.data || []).map((row) => [row.id, row]))
  const shiftMap = new Map((shiftsResult.data || []).map((row) => [row.id, row]))
  const departmentMap = new Map((departmentsResult.data || []).map((row) => [row.id, row.name]))
  const namedAllocations = (allocationResult.data || []).map((row) => ({ ...row, employee_name: employeeMap.get(row.employee_id)?.full_name }))
  let rows = allocationReport({ allocations: namedAllocations, attendance: attendanceResult.data || [], employees: [...employeeMap.values()] }).map((row) => ({ ...row, employee: employeeMap.get(row.employee_id), machine: machineMap.get(row.machine_id || row.work_area_id), shift: shiftMap.get(row.shift_id), department_name: departmentMap.get(row.department_id) || '' }))
  if (req.query.employee_id) rows = rows.filter((row) => row.employee_id === req.query.employee_id)
  return { rows, attendance: attendanceResult.data || [], employees: employeeMap, machines: machineMap, shifts: shiftMap, from, to }
}

router.get('/employee-machine-time', view, async (req, res) => {
  try { const report = await getReport(req); return res.json({ data: { rows: report.rows, from: report.from, to: report.to } }) } catch (error) { return fail(res, error) }
})

router.get('/employee-machine-time.xlsx', view, async (req, res) => {
  try {
    const data = await getReport(req)
    const workbook = new ExcelJS.Workbook()
    workbook.creator = 'Sudarshan Factory ERP'
    const sheet = workbook.addWorksheet('Employee machine time')
    sheet.columns = [
      ['Employee', 28], ['Employee ID', 16], ['Department', 22], ['Shift date', 14], ['Shift', 16], ['Machine / work area', 26], ['Role', 14], ['Operator helped', 24], ['Start (IST)', 23], ['End (IST)', 23], ['Machine minutes', 18], ['Total machine minutes', 22], ['Present minutes', 18], ['Unassigned minutes', 20], ['Attendance', 18],
    ].map(([header, width]) => ({ header, key: header, width }))
    const formatter = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium', hour12: true })
    const fmt = (value) => value ? formatter.format(new Date(value)) : ''
    for (const row of data.rows) sheet.addRow({
      Employee: row.employee?.full_name || '', 'Employee ID': row.employee?.employee_code || '', Department: row.department_name,
      'Shift date': row.shift_date, Shift: row.shift?.name || '', 'Machine / work area': row.machine?.name || row.machine?.machine_no || '', Role: row.assigned_role,
      'Operator helped': (row.operators_helped || []).join(', '), 'Start (IST)': fmt(row.clipped_start_at), 'End (IST)': fmt(row.clipped_end_at),
      'Machine minutes': row.minutes, 'Total machine minutes': row.total_machine_minutes,
      'Present minutes': row.total_present_minutes, 'Unassigned minutes': row.unassigned_minutes,
      Attendance: row.no_attendance ? 'No attendance' : 'Recorded',
    })
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17243E' } }
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Content-Disposition', `attachment; filename="employee-machine-time-${data.from}-${data.to}.xlsx"`)
    await workbook.xlsx.write(res); res.end()
  } catch (error) { return fail(res, error) }
})

module.exports = router
