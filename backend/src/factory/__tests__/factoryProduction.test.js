'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { parseProductionJson, computeProductionWarnings, shiftStartForPunch, overlapMinutes, valueOf } = require('../factoryProduction')

test('malformed vision JSON fails closed for review', () => {
  assert.throws(() => parseProductionJson('{oops'), (error) => error.code === 'FACTORY_BAD_AI_JSON' && error.status === 502)
})

test('struck-out production row stays in extraction and is flagged without adding pcs', () => {
  const parsed = parseProductionJson(JSON.stringify({ rows: [{ sl_no:{value:1,confidence:.9},pcs:{value:12,confidence:.9},weight_kg:{value:20,confidence:.9},struck_out:{value:true,confidence:.95} }] }))
  assert.equal(parsed.rows.length,1)
  assert.equal(valueOf(parsed.rows[0].struck_out),true)
  assert.ok(computeProductionWarnings(parsed).some((warning)=>warning.code==='STRUCK_OUT_ROW'))
})

test('production today mismatch is reported', () => {
  const parsed = parseProductionJson(JSON.stringify({ rows:[{sl_no:{value:1,confidence:.9},pcs:{value:4,confidence:.9},struck_out:{value:false,confidence:.9}}], footer:{production_today:{value:9,confidence:.9}} }))
  assert.ok(computeProductionWarnings(parsed).some((warning)=>warning.code==='PCS_TOTAL_MISMATCH'))
})

test('night shift early-morning punch keeps the shift start date', () => {
  assert.equal(shiftStartForPunch('2026-12-10T01:30:00+05:30','SECOND'),'2026-12-09')
})

test('allocation time is clipped to the paper shift window', () => {
  const allocation={start_at:'2026-12-09T01:00:00Z',end_at:'2026-12-09T12:00:00Z'}
  assert.equal(overlapMinutes(allocation,new Date('2026-12-09T00:30:00Z'),new Date('2026-12-09T06:30:00Z')),330)
})

test('duplicate file and machine-shift-date uniqueness are defined in the migration', () => {
  const sql=fs.readFileSync(path.resolve(__dirname,'../../../../supabase-003-factory-production-migration.sql'),'utf8')
  assert.match(sql,/file_hash text not null unique/)
  assert.match(sql,/factory_production_machine_shift_date_unique[\s\S]*?on public\.factory_production_sheets\(machine_id,shift_id,shift_date\) where status<>'void'/)
})

test('confirmed production records are immutable until voided with reason', () => {
  const sql=fs.readFileSync(path.resolve(__dirname,'../../../../supabase-003-factory-production-migration.sql'),'utf8')
  assert.match(sql,/old\.status='confirmed' and new\.status<>'void'[\s\S]*?Confirmed production sheets are immutable/)
  assert.match(sql,/p_reason text[\s\S]*?A reason is required to void a production sheet/)
})

test('department scope guard derives allowed departments from the verified principal', () => {
  const route=fs.readFileSync(path.resolve(__dirname,'../../routes/factoryProduction.js'),'utf8')
  assert.match(route,/function assertDepartment\(req, departmentId\)[\s\S]*?req\.factory\.departmentIds\.includes\(departmentId\)/)
  assert.match(route,/assertDepartment\(req, machine\.department_id\)/)
  assert.match(route,/p_actor_id:req\.factory\.userId/)
})
