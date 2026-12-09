const test = require('node:test')
const assert = require('node:assert/strict')
const ExcelJS = require('exceljs')
const { parseFactoryWorkbook, normalizeName, buildDuplicateCandidates } = require('../factoryWorkbookParser')

async function makeWorkbook() {
  const workbook = new ExcelJS.Workbook()
  const department = workbook.addWorksheet('Mixture Department')
  department.getCell('A4').value = 'MACHINE / WORK AREA DETAILS'
  department.addRow([])
  department.addRow(['Machine / Area No.','Machine / Work Area Description','Machine / Area Status'])
  department.addRow(['Machine 1','Mixer new (175 kg)','Running'])
  department.getCell('A8').value = 'SHIFT-WISE STAFF DETAILS'
  department.addRow(['S.No.','Shift','Machine / Area Assignment','Designation / Role','Employee Name','Employment Status'])
  department.addRow([1,'First Shift','Department team','Operator','Worker One (P)','Not specified'])
  department.addRow([2,'Not specified','Department team','Helper','Worker Two','Not specified'])
  department.addRow([3,'Second Shift','Department team','Helper','','Vacant / Not specified'])

  const cnc = workbook.addWorksheet('CNC Department')
  cnc.getCell('A4').value = 'CNC MACHINE STATUS — 4 MACHINES PER ROW'
  cnc.getCell('A5').value = 'MACHINE 1'; cnc.mergeCells('A5:C5')
  cnc.getCell('D5').value = 'MACHINE 2'; cnc.mergeCells('D5:F5')
  cnc.getCell('G5').value = 'MACHINE 3'; cnc.mergeCells('G5:I5')
  cnc.getCell('J5').value = 'MACHINE 4'; cnc.mergeCells('J5:L5')
  for (const [col, first, second] of [[1,'Auto Machine','No Operator'],[4,'Under Maintenance','Not assigned'],[7,'Operator A','Not provided'],[10,'No Operator','Not provided']]) {
    cnc.getRow(6).getCell(col).value = `First: ${first}`
    cnc.mergeCells(6,col,6,col+2)
    cnc.getRow(7).getCell(col).value = `Second: ${second}`
    cnc.mergeCells(7,col,7,col+2)
  }
  cnc.getCell('A10').value = 'SHIFT-WISE STAFF DETAILS'
  cnc.addRow(['S.No.','Shift','Machine / Area Assignment','Designation / Role','Employee Name','Employment Status'])
  cnc.addRow([1,'First Shift','CNC Machine team','Supervisor','Supervisor One','Not specified'])
  return workbook.xlsx.writeBuffer()
}

test('normalizes names only for matching', () => {
  assert.equal(normalizeName('  KÁRTIK(P)  '), 'kartik p')
})

test('parses roster values, source statuses, vacancies, and unassigned shifts', async () => {
  const buffer = await makeWorkbook()
  const result = await parseFactoryWorkbook(buffer, { operator:'operator', helper:'helper', supervisor:'supervisor' })
  const worker = result.employees.find((row) => row.full_name === 'Worker One')
  const mixer = result.machines.find((row) => row.machine_no === '1' && row.department_name === 'Mixture Department')
  assert.equal(mixer.capacity,175)
  assert.equal(mixer.capacity_unit,'kg')
  assert.equal(mixer.operational_status,'running')
  assert.equal(worker.employment_status,'permanent')
  assert.equal(worker.source_raw_text,'Worker One (P)')
  assert.equal(worker.primary_role,'operator')
  assert.equal(worker.shift_code,'FIRST')
  const unspecified = result.employees.find((row) => row.full_name === 'Worker Two')
  assert.equal(unspecified.employment_status,'unspecified')
  assert.equal(unspecified.shift_code,null)
  assert.equal(result.vacancies.length,1)
  assert.equal(result.employees.length,3)
})

test('parses the CNC visual board without treating placeholders as employees or statuses', async () => {
  const result = await parseFactoryWorkbook(await makeWorkbook(), { operator:'operator', helper:'helper', supervisor:'supervisor' })
  const cnc = result.machines.filter((row) => row.department_name === 'CNC Department')
  assert.equal(cnc.length,4)
  assert.equal(cnc.find((row) => row.machine_no==='1').machine_type,'Auto Machine')
  assert.equal(cnc.find((row) => row.machine_no==='1').operational_status,'not_specified')
  assert.equal(cnc.find((row) => row.machine_no==='2').operational_status,'under_maintenance')
  assert.equal(cnc.find((row) => row.machine_no==='3').operational_status,'running')
  assert.equal(cnc.find((row) => row.machine_no==='4').operational_status,'not_specified')
  assert.deepEqual(result.cnc_board.under_maintenance,['2'])
  assert.deepEqual(result.cnc_board.auto_machines,['1'])
  assert.equal(result.employees.some((row) => /no operator|not assigned|not provided/i.test(row.full_name)),false)
})

test('flags name matches for explicit admin decisions and hashes the source workbook', async () => {
  const buffer = await makeWorkbook()
  const result = await parseFactoryWorkbook(buffer,{operator:'operator',helper:'helper',supervisor:'supervisor'})
  assert.equal(result.file_hash.length,64)
  assert.equal(result.file_hash,(await parseFactoryWorkbook(buffer,{operator:'operator',helper:'helper',supervisor:'supervisor'})).file_hash)
  assert.ok(Array.isArray(result.duplicate_candidates))
})

test('flags the workbook spelling candidates without merging them', () => {
  const people = [
    { full_name:'Prashantjeet', normalized_name:'prashantjeet', source_sheet:'Coupler', source_row:10 },
    { full_name:'Prasanthjit Das', normalized_name:'prasanthjit das', source_sheet:'CNC', source_row:10 },
    { full_name:'Hitesh', normalized_name:'hitesh', source_sheet:'CNC', source_row:11 },
    { full_name:'Jitesh', normalized_name:'jitesh', source_sheet:'Grinder', source_row:8 },
    { full_name:'shambu', normalized_name:'shambu', source_sheet:'Late CNC', source_row:8 },
    { full_name:'shambu das', normalized_name:'shambu das', source_sheet:'Loading CNC', source_row:8 },
  ]
  const candidates=buildDuplicateCandidates(people)
  const names=candidates.map((candidate)=>candidate.rows.map((row)=>row.full_name).sort().join('|'))
  assert.ok(names.includes('Prasanthjit Das|Prashantjeet'))
  assert.ok(names.includes('Hitesh|Jitesh'))
  assert.ok(names.includes('shambu|shambu das'))
  assert.equal(candidates.every((candidate)=>candidate.rows.length>0),true)
})
